# UltraScale

A portable Windows app for AI image upscaling, with face restoration.

- **Upscaling:** Real-ESRGAN models on NCNN/Vulkan, plus a downloadable model catalogue that can check for model updates. Real-CUGAN and waifu2x are optional engines.
- **Face restoration:** GFPGAN 1.4 or CodeFormer on ONNX Runtime. It runs on the graphics card through DirectML and moves to the processor if the card fails. Faces are found with YOLOv8-face, including small faces in group photos.
- **Workflow:** queue with per-file progress, presets, crop, "Run the model twice", watch folder and Explorer right-click.
- **Viewer:** split, side-by-side or single view, with smooth zoom on very large images.
- **Input:** JPG, HEIC, PNG, WEBP, AVIF, BMP and TIFF. Phone photos keep their colours and orientation. **Output:** PNG, JPG, WEBP and AVIF.
- **Portable:** settings, logs and downloaded models live in a `data` folder beside `UltraScale.exe`. Nothing is written to AppData.

## Download

Get the latest Windows build from [Releases](https://github.com/iyenice/ultrascale/releases), unzip it anywhere and run `UltraScale.exe`.

## Build

```
npm install
npm run dist:win
```

The app is written to `dist/win-unpacked`. The main process compiles to `export/electron` and the interface (a Next.js static export) to `renderer/out`.

## Tests

```
npm run build && npm test            # rules that need no window
npm run dist:linux-test              # Linux build used only for testing
npm run test:app                     # the whole app, needs a screen (or xvfb-run)
npm run test:window                  # opens the finished Windows build (dist/win-unpacked)
```

The app tests replace the engine with `tests/app/fake-engine.js`. Set `REAL_ENGINE`, `FACE_MODELS`, `FACE_PHOTO`, `HEIC_PHOTO` and `ADD_ONS` to run the tests that need the real ones; without them those tests are shown as skipped.

## Repository layout

| Folder | Contents |
|---|---|
| `electron/` | Main process: engine runs, face restoration worker, model catalogue |
| `renderer/` | Interface |
| `common/` | Code shared by both |
| `resources/` | Bundled engine (`win/bin`) and the built-in models |
| `catalog/` | Extra models offered on the Models page |
| `build-tools/` | App icon and the script that stamps the exe's icon and version |

## License

GNU AGPL-3.0. See `LICENSE` and `NOTICE`. Models keep their own licenses: see `Real-ESRGAN_LICENSE.txt` and `catalog/README.md`.
