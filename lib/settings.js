// =========================================================
// PENGATURAN. Ubah di sini, lalu deploy ulang.
// =========================================================

/** Isi jawaban /main bila semua pemeriksaan lolos. */
export const RESPONSE_SERVER = "Halllpoooo";

/** Versi script yang boleh masuk (harus sama persis). Urutan pertama = versi terbaru. */
export const ALLOWED_VERSIONS = ["1.0.0"];

/** Nilai header x-package yang diterima (di GameGuardian: gg.getTargetPackage()). */
export const ALLOWED_PACKAGES = ["com.mobile.legends"];

/** Username Telegram Administrator tanpa @. Kosong = memakai env TELEGRAM_ALERT_USERNAME. */
export const ADMIN_TELEGRAM_USERNAME = "";

/** Selisih maksimal antara jam client dan jam server (detik). */
export const MAX_CLOCK_SKEW_SEC = 120;

/**
 * true = /license/validate dan file VIP hanya bisa diambil setelah lolos /main
 * (client mengirim header x-main-ticket). Nyalakan SETELAH script client memanggil /main;
 * kalau dinyalakan lebih dulu, semua pengguna akan ditolak.
 */
export const WAJIB_LEWAT_MAIN = false;
