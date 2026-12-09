/** Spanish translations of the weekly newsletter: the super admin's panel, the profile switch, the unsubscribe page. */
const dict: Record<string, string> = {
  // Admin panel
  "Weekly newsletter": "Boletín semanal",
  "Every Monday the newsletter of the past week is drafted on its own: features switched on, feature requests shipped, and what the weekly Claude job wrote from the changes deployed. You get an email at 10:00; nothing reaches the members until you send it.":
    "Cada lunes el boletín de la semana pasada se prepara solo: funciones activadas, ideas entregadas y lo que la tarea semanal de Claude redactó a partir de los cambios desplegados. Recibes un correo a las 10:00; nada llega a los miembros hasta que lo envíes.",
  "The “Weekly newsletter” feature is off: no draft is made on its own and sending is blocked. You can still prepare, edit and test one.":
    "La función «Weekly newsletter» está desactivada: no se prepara ningún borrador solo y el envío está bloqueado. Aun así puedes preparar, editar y probar uno.",
  "Prepare last week's": "Preparar el de la semana pasada",
  "Prepare this week's": "Preparar el de esta semana",
  "No newsletter yet.": "Todavía no hay boletín.",
  "Week of {period}": "Semana del {period}",
  "Sent": "Enviado",
  "Skipped": "Omitido",
  "Introduction": "Introducción",
  "Write {username} to greet each member by name. Untick an item to leave it out; what you change here is never overwritten by the automatic passes.":
    "Escribe {username} para saludar a cada miembro por su nombre. Desmarca un elemento para dejarlo fuera; lo que cambies aquí nunca lo sobrescriben las pasadas automáticas.",
  "No item yet: add one, or wait for the weekly Claude job.": "Todavía no hay elementos: añade uno o espera la tarea semanal de Claude.",
  "Include in the newsletter": "Incluir en el boletín",
  "Section": "Sección",
  "New feature": "Novedad",
  "Improvement": "Mejora",
  "Fix": "Corrección",
  "Your idea, shipped": "Tu idea, entregada",
  "Feature switched on": "Función activada",
  "Feature request": "Idea del tablero",
  "Claude": "Claude",
  "Added by hand": "Añadido a mano",
  "Edited": "Editado",
  "What changes for the members": "Qué cambia para los miembros",
  "Add an item": "Añadir un elemento",
  "Closing words": "Despedida",
  "Skip this week": "Omitir esta semana",
  "Skip the newsletter of {week}? Nothing will be sent for this week.": "¿Omitir el boletín {week}? No se enviará nada esta semana.",
  "Bring this draft back": "Recuperar este borrador",
  "Leave without saving your changes?": "¿Salir sin guardar los cambios?",
  "Unsaved changes: the preview shows the last saved version.": "Cambios sin guardar: la vista previa muestra la última versión guardada.",
  "Unknown week.": "Semana desconocida.",
  "This newsletter was already sent or skipped.": "Este boletín ya se envió o se omitió.",
  "The newsletter changed meanwhile: reload it.": "El boletín cambió mientras tanto: vuelve a cargarlo.",
  "Tick at least one item to send.": "Marca al menos un elemento para enviar.",
  // Email to the super admin
  "Newsletter {week} ready to review": "Boletín {week} listo para revisar",
  "The draft of the newsletter for the week of {from} to {to} is ready: {included} of {items} items ticked.":
    "El borrador del boletín de la semana del {from} al {to} está listo: {included} de {items} elementos marcados.",
  "Nothing is sent to the members until you send it. Review it, edit it, send yourself a test, then send it or skip the week:":
    "No se envía nada a los miembros hasta que lo envíes. Revísalo, edítalo, envíate una prueba y luego envíalo u omite la semana:",
  // Profile
  "Once a week, the new features and fixes of OnlyCase.": "Una vez por semana, las novedades y correcciones de OnlyCase.",
  // Unsubscribe page
  "Open OnlyCase": "Abrir OnlyCase",
  "This account no longer exists": "Esta cuenta ya no existe",
  "You no longer receive the newsletter": "Ya no recibes el boletín",
  "You can turn it back on in your profile.": "Puedes volver a activarlo en tu perfil.",
  "Stop receiving the newsletter?": "¿Dejar de recibir el boletín?",
  "You will no longer receive the weekly OnlyCase newsletter. Account emails (security, purchases) are still sent.":
    "Ya no recibirás el boletín semanal de OnlyCase. Los correos de tu cuenta (seguridad, compras) se siguen enviando.",
  "Unsubscribe": "Darse de baja",
  "Something went wrong. Turn the newsletter off in your profile instead.": "Algo salió mal. Desactiva el boletín desde tu perfil.",
};

export default dict;
