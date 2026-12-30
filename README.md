# Phone Transfer

Do phones (iPhone, iPad, Android) ya PC ke beech photos, videos aur files seedha browser se bhejne wali website. App install nahi karni.

- Files seedha ek device se dusre device jaati hain (WebRTC). Beech mein koi server nahi.
- Dono devices same Wi-Fi ya ek dusre ke hotspot par hone chahiye.
- File 1 MB ke blocks mein 4 parallel connections par jaati hai.

## Files

| File | Kaam |
|---|---|
| `index.html` | Page aur design |
| `app.js` | Buttons, QR, progress, Save |
| `link.js` | Do QR code se phones ko jodna |
| `transfer.js` | File ko tukdon mein bhejna aur jodna |
| `store.js` | Aayi hui file ko storage mein likhna |
| `sw.js` | Website bina internet ke khulna. Koi file badlo to isme `CACHE` ka number badhao |

`qr.js` (qrcode-generator, MIT), `jsqr.js` (jsQR, Apache-2.0), `font.woff2` (Gabarito, OFL 1.1).
