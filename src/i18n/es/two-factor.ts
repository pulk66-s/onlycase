/** Verificación en dos pasos (flag twoFactor: inicio de sesión, ajustes de la cuenta, moderación, src/server/two-factor.ts). */
const twoFactor: Record<string, string> = {
  // Servidor
  "Two-factor authentication is not available right now (no encryption key is configured on the server). Try again later.":
    "La verificación en dos pasos no está disponible por ahora (no hay ninguna clave de cifrado configurada en el servidor). Vuelve a intentarlo más tarde.",
  "Invalid code. Check your authenticator app (or use a recovery code) and try again.": "Código no válido. Comprueba tu aplicación de autenticación (o usa un código de recuperación) y vuelve a intentarlo.",
  "Moderators must turn on two-factor authentication first: Profile → Account settings → Two-factor authentication.":
    "Los moderadores deben activar primero la verificación en dos pasos: Perfil → Ajustes de la cuenta → Verificación en dos pasos.",
  "Two-factor authentication is already on.": "La verificación en dos pasos ya está activada.",
  "Start the setup again: no two-factor setup is in progress.": "Vuelve a empezar la configuración: no hay ninguna configuración de verificación en dos pasos en curso.",
  "Two-factor authentication is not on.": "La verificación en dos pasos no está activada.",
  "Log in again with your two-factor code to use the moderation tools.": "Vuelve a iniciar sesión con tu código de verificación en dos pasos para usar las herramientas de moderación.",
  "Incorrect password.": "Contraseña incorrecta.",
  "For your security, log in again, then change two-factor authentication within 10 minutes.":
    "Por seguridad, vuelve a iniciar sesión y cambia la verificación en dos pasos en los 10 minutos siguientes.",
  "Your sign-in has expired. Log in again.": "Tu inicio de sesión ha caducado. Vuelve a iniciar sesión.",

  // Inicio de sesión
  "Two-factor authentication": "Verificación en dos pasos",
  "Enter the 6-digit code from your authenticator app, or one of your recovery codes.": "Introduce el código de 6 cifras de tu aplicación de autenticación, o uno de tus códigos de recuperación.",
  "Code": "Código",

  // Ajustes de la cuenta
  "Two-factor authentication is on ✓": "Verificación en dos pasos activada ✓",
  "Two-factor authentication is off.": "Verificación en dos pasos desactivada.",
  "On · {n} recovery code left": "Activada · queda {n} código de recuperación",
  "On · {n} recovery codes left": "Activada · quedan {n} códigos de recuperación",
  "Not available yet: the server has no encryption key for it.": "Todavía no disponible: el servidor no tiene clave de cifrado para ello.",
  "Off: required to use the moderation tools.": "Desactivada: obligatoria para usar las herramientas de moderación.",
  "Off: add a code from an authenticator app to your sign-in.": "Desactivada: añade un código de una aplicación de autenticación a tu inicio de sesión.",
  "Turn on": "Activar",
  "Turn off": "Desactivar",
  "Add OnlyCase to your authenticator app (Google Authenticator, Aegis, 1Password…): open the link on this device, or type the key by hand.":
    "Añade OnlyCase a tu aplicación de autenticación (Google Authenticator, Aegis, 1Password…): abre el enlace en este dispositivo o escribe la clave a mano.",
  "Open in my authenticator app": "Abrir en mi aplicación de autenticación",
  "Setup key": "Clave de configuración",
  "6-digit code": "Código de 6 cifras",
  "Then enter the code the app shows to confirm.": "Después introduce el código que muestra la aplicación para confirmar.",
  "Confirm": "Confirmar",
  "Code or recovery code": "Código o código de recuperación",
  "Recovery codes": "Códigos de recuperación",
  "Save these recovery codes now: each one signs you in once if you lose your phone. They won't be shown again.":
    "Guarda ahora estos códigos de recuperación: cada uno te permite iniciar sesión una vez si pierdes tu teléfono. No se volverán a mostrar.",
  "Copied ✓": "Copiado ✓",
  "I saved them": "Ya los he guardado",

  // Moderación
  "Two-factor authentication reset": "Verificación en dos pasos restablecida",
  "Reset the two-factor authentication of @{username}? They will sign in with their password alone until they set it up again.":
    "¿Restablecer la verificación en dos pasos de @{username}? Esta cuenta iniciará sesión solo con su contraseña hasta que la vuelva a configurar.",
  "This account has no two-factor authentication.": "Esta cuenta no tiene verificación en dos pasos.",
  "Reset 2FA": "Restablecer 2FA",
};
export default twoFactor;
