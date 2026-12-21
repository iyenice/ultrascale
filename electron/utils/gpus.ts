import { app } from "electron";
import { execFile } from "child_process";

export type DetectedGpu = {
  index: number; // DXGI adapter index (matches DirectML deviceId)
  name: string;
  vendorId: number;
  vramMB: number;
  discrete: boolean;
};

let gpuInfoOnce: Promise<unknown> | null = null;
let detectedGpusPromise: Promise<DetectedGpu[]> | null = null;

export function getBasicGpuInfo(): Promise<unknown> {
  gpuInfoOnce ??= app.getGPUInfo("basic");
  return gpuInfoOnce;
}

const DXGI_SCRIPT = `
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Collections.Generic;
public class DxgiProbe {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct DXGI_ADAPTER_DESC1 {
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string Description;
    public uint VendorId;
    public uint DeviceId;
    public uint SubSysId;
    public uint Revision;
    public UIntPtr DedicatedVideoMemory;
    public UIntPtr DedicatedSystemMemory;
    public UIntPtr SharedSystemMemory;
    public long AdapterLuid;
    public uint Flags;
  }
  [DllImport("dxgi.dll")]
  static extern int CreateDXGIFactory1(ref Guid riid, out IntPtr ppFactory);
  [UnmanagedFunctionPointer(CallingConvention.StdCall)]
  delegate int EnumAdapters1Del(IntPtr factory, uint index, out IntPtr adapter);
  [UnmanagedFunctionPointer(CallingConvention.StdCall)]
  delegate int GetDesc1Del(IntPtr adapter, out DXGI_ADAPTER_DESC1 desc);
  public static string[] List() {
    var result = new List<string>();
    Guid iid = new Guid("770aae78-f26f-4dba-a829-253c83d1b387");
    IntPtr factory;
    if (CreateDXGIFactory1(ref iid, out factory) != 0) return result.ToArray();
    IntPtr vtbl = Marshal.ReadIntPtr(factory);
    var enumFn = (EnumAdapters1Del)Marshal.GetDelegateForFunctionPointer(Marshal.ReadIntPtr(vtbl, 12 * IntPtr.Size), typeof(EnumAdapters1Del));
    for (uint i = 0; ; i++) {
      IntPtr adapter;
      if (enumFn(factory, i, out adapter) != 0) break;
      IntPtr avtbl = Marshal.ReadIntPtr(adapter);
      var descFn = (GetDesc1Del)Marshal.GetDelegateForFunctionPointer(Marshal.ReadIntPtr(avtbl, 10 * IntPtr.Size), typeof(GetDesc1Del));
      DXGI_ADAPTER_DESC1 d;
      if (descFn(adapter, out d) == 0 && (d.Flags & 2) == 0) {
        result.Add(i + "|" + d.VendorId + "|" + (long)d.DedicatedVideoMemory + "|" + d.Description.Trim());
      }
      Marshal.Release(adapter);
    }
    Marshal.Release(factory);
    return result.ToArray();
  }
}
"@
[DxgiProbe]::List()
`;

function queryDxgiAdapters(): Promise<DetectedGpu[]> {
  return new Promise((resolve) => {
    if (process.platform !== "win32") return resolve([]);
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", DXGI_SCRIPT],
      { windowsHide: true, timeout: 6000 },
      (err, stdout) => {
        if (err) return resolve([]);
        const out: DetectedGpu[] = [];
        for (const raw of String(stdout).split(/\r?\n/)) {
          const line = raw.trim();
          if (!line) continue;
          const parts = line.split("|");
          if (parts.length < 4) continue;
          const index = Number(parts[0]);
          const vendorId = Number(parts[1]);
          const vramMB = Math.round(Number(parts[2]) / (1024 * 1024));
          const name = parts.slice(3).join("|").trim();
          if (!isFinite(index) || !name) continue;
          const discrete =
            vendorId === 0x10de ||
            vendorId === 0x1002 ||
            vramMB >= 1024 ||
            /nvidia|geforce|rtx|gtx|quadro|radeon|rx\s*\d/i.test(name);
          out.push({ index, name, vendorId, vramMB, discrete });
        }
        resolve(out);
      },
    );
  });
}

export function getDetectedGpus(): Promise<DetectedGpu[]> {
  if (detectedGpusPromise) return detectedGpusPromise;
  detectedGpusPromise = (async () => {
    const dxgi = await queryDxgiAdapters();
    if (dxgi.length > 0) return dxgi;
    const info = (await getBasicGpuInfo().catch(() => null)) as any;
    const raw: any[] = Array.isArray(info?.gpuDevice) ? info.gpuDevice : [];
    const vendorLabel: Record<number, string> = {
      0x10de: "NVIDIA",
      0x1002: "AMD",
      0x8086: "Intel",
    };
    return raw.map((g, index) => {
      const vendorId = Number(g?.vendorId ?? 0);
      const name = g?.deviceString || vendorLabel[vendorId] || `GPU ${index}`;
      const discrete = vendorId === 0x10de || vendorId === 0x1002;
      return { index, name, vendorId, vramMB: 0, discrete };
    });
  })();
  return detectedGpusPromise;
}
