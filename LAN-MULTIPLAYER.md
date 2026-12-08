# Worm Zone Perkalian — WebRTC Multiplayer

## Arsitektur yang disepakati
- 2–5 pemain melalui browser.
- Game tetap berbasis HTML Canvas, CSS, dan JavaScript asli.
- Firebase Hosting untuk distribusi melalui `web.app`.
- Firebase Realtime Database hanya untuk signaling awal WebRTC (offer, answer, ICE candidates, dan metadata room sementara).
- WebRTC DataChannel untuk seluruh paket gameplay setelah koneksi terbentuk.
- Cloud Firestore disiapkan untuk leaderboard setelah pertandingan.
- Tidak ada Node.js game server, Socket.IO, atau Firebase write untuk posisi/gerakan/tick gameplay.

## Tahap 1 — fondasi signaling
File:
- `firebase-config.js`: konfigurasi Firebase Web App (isi sendiri dari Firebase Console).
- `multiplayer-signaling.js`: helper browser untuk membuat room sebagai Host dan bergabung sebagai peer.
- `index.html`: sengaja belum diubah agar mekanisme game asli tetap aman.

### Prasyarat Firebase
Di Firebase Console untuk project game:
1. Tambahkan Firebase Web App.
2. Aktifkan Authentication > Sign-in method > Anonymous.
3. Buat Realtime Database di region terdekat (misalnya Singapore/asia-southeast1).
4. Isi nilai `firebaseConfig` pada `firebase-config.js`.
5. Aktifkan Firebase Hosting untuk deployment berikutnya.

Contoh Realtime Database Rules untuk prototipe signaling:
```json
{
  "rules": {
    "rooms": {
      "$room": {
        ".read": "auth != null",
        ".write": "auth != null",
        ".validate": "newData.hasChildren(['hostId', 'hostUid', 'status', 'createdAt'])",
        "peers": {
          "$peer": {
            ".read": "auth != null",
            ".write": "auth != null"
          }
        }
      }
    }
  }
}
```
Rules di atas adalah aturan prototipe yang mengharuskan login anonim, bukan kontrol akses room yang kuat. Sebelum rilis publik, rules perlu diperketat agar peserta hanya dapat membaca/menulis signaling room yang diikutinya dan host saja yang dapat mengubah status room. Kode room bukan rahasia autentikasi.

### Kontrak API browser
```js
import { createHostRoom, joinRoom } from "./multiplayer-signaling.js";

const host = await createHostRoom({
  name: "Host",
  onPeer: ({ peerId, channel }) => {
    channel.onmessage = (event) => {
      const packet = JSON.parse(event.data);
      // Tahap berikutnya: proses input gameplay pemain.
    };
  },
  onStatus: console.log
});
// host.roomCode -> bagikan kepada pemain
// host.broadcast({ type: "ping", at: Date.now() });
// await host.close();

const guest = await joinRoom({
  roomCode: "ABCDE",
  name: "Pemain 2",
  onData: (packet) => console.log(packet),
  onStatus: console.log
});
// guest.send({ type: "ping", at: Date.now() });
// await guest.close();
```

## Catatan teknis dan batasan
- Tahap 1 menyediakan fondasi signaling; belum ada lobby UI atau integrasi gameplay.
- DataChannel dibuat reliable dan ordered untuk paket kontrol/gameplay awal. Optimasi paket snapshot berfrekuensi tinggi akan ditentukan pada tahap sinkronisasi.
- STUN publik digunakan untuk membantu ICE. Koneksi LAN biasanya dapat memakai host candidates, tetapi firewall, AP/client isolation, atau kebijakan jaringan dapat menghalangi koneksi.
- TURN relay dapat diperlukan untuk jaringan tertentu; layanan TURN publik tidak diasumsikan tersedia.
- Jika Host menutup browser atau terputus, room/pertandingan tidak memiliki host failover pada versi awal.
- Jangan pernah menyimpan service-account key di frontend atau repository.
- Jangan deploy sebagai multiplayer siap pakai sebelum pengujian dua browser dan aturan keamanan signaling diperiksa.

## Status
Tahap 1: helper signaling dibuat; menunggu konfigurasi Firebase milik pemilik project dan pengujian koneksi nyata.
Tahap 2: lobby UI dan tes DataChannel dua browser.


## Tahap 2 — halaman uji koneksi DataChannel
File baru:
- `multiplayer-test.html`: halaman pengujian terpisah, tidak mengganti `index.html`.

Cara menguji setelah konfigurasi Firebase diisi:
1. Jalankan/deploy branch ini pada origin HTTPS (Firebase Hosting cocok).
2. Buka `multiplayer-test.html` pada browser Host.
3. Klik **Buat ruang**, lalu bagikan kode 5 karakter.
4. Buka halaman yang sama pada browser/perangkat kedua dan masukkan kode tersebut.
5. Tunggu status DataChannel tersambung, lalu kirim pesan dua arah dan tekan **Kirim ping**.
6. Catat hasil RTT dan uji juga dari perangkat berbeda pada Wi-Fi yang sama.

Kriteria lulus awal:
- Kedua browser menampilkan status DataChannel tersambung.
- Pesan teks diterima dua arah.
- Ping mendapat pong dan menampilkan RTT.
- Menutup salah satu sisi membuat status sisi lain berubah/terputus.

Halaman ini hanya menguji signaling dan transportasi data. Belum ada simulasi worm, sinkronisasi posisi, collision PvP, atau leaderboard. Pengujian nyata tetap diperlukan; penambahan file belum berarti koneksi sudah tervalidasi.
