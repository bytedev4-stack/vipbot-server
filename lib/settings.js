// =========================================================
// PENGATURAN. Ubah di sini, lalu deploy ulang.
// =========================================================

/** Isi jawaban /main bila semua pemeriksaan lolos. */
export const RESPONSE_SERVER = "d656fcf5e7ffedf12b2334a8e1e3c2d7c9dce355edf7d7342c361e3031a8dde9bb9ecce6dc47fbeed5fdf3f5e6322fe9a9dbc3d3bde9cd46f1f3e33938f12b2723eda9e2b3d0b8ed9d4fe9eee2f42424eef223abb3adb4d388aba617e9b8ab27ee23eb23f2ddb3ab86d1badbd346adb7a4edefebe72e32dba8eec6e3";

/** Versi script yang boleh masuk (harus sama persis). Urutan pertama = versi terbaru. */
export const ALLOWED_VERSIONS = ["CompilerV4"];

/** Nilai header x-package yang diterima (di GameGuardian: gg.getTargetPackage()). */
export const ALLOWED_PACKAGES = ["com.mobile.legends"];

/** Username Telegram Administrator tanpa @. Kosong = memakai env TELEGRAM_ALERT_USERNAME. */
export const ADMIN_TELEGRAM_USERNAME = "DinoTz";

/** Selisih maksimal antara jam client dan jam server (detik). */
export const MAX_CLOCK_SKEW_SEC = 120;

/**
 * true = /license/validate dan file VIP hanya bisa diambil setelah lolos /main
 * (client mengirim header x-main-ticket). Nyalakan SETELAH script client memanggil /main;
 * kalau dinyalakan lebih dulu, semua pengguna akan ditolak.
 */
export const WAJIB_LEWAT_MAIN = false;
