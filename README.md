# DinoTz

## Struktur

- `api/`, `lib/`, `routes/` : server
- `files/vip/` : data script (`config`, `lang`, `hero`, `preset`), hanya untuk pengguna yang sudah login
- `files/client/` : file untuk script tanpa login
- `scripts/` : alat admin dan server lokal

## Mengubah data

Edit file di `files/vip/`, lalu deploy. Hash dihitung otomatis dan ditandatangani di `/license/validate`.
Pengguna yang sedang menjalankan script perlu menjalankannya ulang.
Jangan taruh data ini di folder publik.
