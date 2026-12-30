# Phone Transfer

Do phones (iPhone, iPad, Android) ya PC ke beech photos, videos aur files seedha browser se bhejne wali website. App install nahi karni.

- Files seedha ek device se dusre device jaati hain (WebRTC). Code se milane ke liye hi public message server lagta hai, files uspar nahi jaati.
- Dono devices same Wi-Fi ya ek dusre ke hotspot par hone chahiye.
- File 256 KB ke blocks mein 16 se 28 parallel connections par jaati hai, taaki Wi-Fi par packet girne se speed na gire.

## Files

| File | Kaam |
|---|---|
| `index.html` | Page aur design |
| `app.js` | Buttons, QR, progress, Save |
| `room.js` | 6 number ke code se do phones ko milana (public message server, sirf address encrypt karke) |
| `link.js` | Phones ke beech seedha connection |
| `transfer.js` | File ko tukdon mein bhejna aur jodna |
| `store.js` | Aayi hui file ko storage mein likhna |
| `sw.js` | Website bina internet ke khulna. Koi file badlo to `V` ka number `sw.js`, `index.html` aur `transfer.js` mein badhao, aur `link.js` ka `VERSION` bhi agar transfer ka tareeka badla ho |

`qr.js` (qrcode-generator, MIT), `jsqr.js` (jsQR, Apache-2.0), `font.woff2` (Gabarito, OFL 1.1).
