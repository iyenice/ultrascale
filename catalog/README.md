# UltraScale model catalogue

Extra upscaling models that UltraScale lists on its Models page and downloads on request. Each model is an NCNN `.param` + `.bin` pair. The scale is read from the file name (`x2`/`2x`, `x3`, `x4`).

## Models

**General**
- `4x_NMKD-Siax_200k`: NMKD Siax, for clean or lightly compressed photos.
- `4x_NMKD-Superscale-SP_178000_G`: NMKD Superscale, for clean real-world photos.
- `RealESRGAN_General_x4_v3`, `RealESRGAN_General_WDN_x4_v3`: small, fast Real-ESRGAN v3 models.
- `uniscale_restore`, by Kim2091.
- `4xLSDIR`, `4xLSDIRplusC`, `4xLSDIRCompactC3`, `4xNomos8kSC`, `4xHFA2k`, by Phhofm.
- `unknown-2.0.1`: a sharp general model of unknown origin.

**Digital art**
- `realesr-animevideov3-x2`, `-x3`, `-x4`: Real-ESRGAN anime video models.

## Credits and licenses

The models belong to their authors and keep their own licenses:
- xinntao, Real-ESRGAN (BSD-3-Clause): https://github.com/xinntao/Real-ESRGAN
- NMKD: https://nmkd.de/?esrgan
- Kim2091: https://upscale.wiki/wiki/User:Kim2091
- Phhofm: https://github.com/Phhofm
