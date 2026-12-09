/** Personas representadas y autorizaciones firmadas (flag modelReleases: estudio, cola de revisión, src/server/model-releases.ts). */
const modelReleases: Record<string, string> = {
  // Declaración (texto versionado, src/lib/model-releases.ts: cambiar el texto = cambiar ATTESTATION_VERSION)
  "I certify that I hold all rights to these photos, that every person listed is an adult and has given their written consent to this publication, and that nobody else can be recognized in them.":
    "Certifico que tengo todos los derechos sobre estas fotos, que cada persona de la lista es mayor de edad y ha dado su consentimiento por escrito a esta publicación, y que nadie más es reconocible en ellas.",

  // Servidor
  "List the people depicted in these photos (at least one).": "Indica las personas que aparecen en estas fotos (al menos una).",
  "At most {max} people depicted per collection.": "Como máximo {max} personas representadas por colección.",
  "Each person depicted needs an alias or a name ({max} characters at most).": "Cada persona representada necesita un alias o un nombre ({max} caracteres como máximo).",
  "Only one person depicted can be you.": "Solo una de las personas representadas puede ser tú.",
  "Certify that every person depicted is an adult and has consented.": "Certifica que cada persona representada es mayor de edad y ha dado su consentimiento.",
  "This collection is suspended.": "Esta colección está suspendida.",
  "Releases can't be stored right now (no encryption key is configured). Try again later.": "Ahora mismo no se pueden guardar las autorizaciones firmadas (no hay ninguna clave de cifrado configurada). Vuelve a intentarlo más tarde.",
  "Upload the signed release as a PDF, JPEG or PNG file (10 MB maximum).": "Sube la autorización firmada en PDF, JPEG o PNG (10 MB como máximo).",
  "Give a reason to open this release ({min} to {max} characters).": "Indica un motivo para abrir esta autorización (de {min} a {max} caracteres).",
  "This release can't be read.": "Esta autorización no se puede leer.",
  "Invalid list of people depicted.": "Lista de personas representadas no válida.",
  "A person whose release is on file keeps their name: list them under it, or add a new person.": "Una persona con una autorización guardada conserva su nombre: inclúyela con ese nombre o añade una persona nueva.",

  // Estudio
  "list the people depicted below": "indica abajo las personas representadas",
  "Who is depicted?": "¿Quién aparece?",
  "Before adding photos, confirm who appears in them: list every person who can be recognized, you included, and certify again for each one.":
    "Antes de añadir fotos, confirma quién aparece en ellas: indica cada persona reconocible, tú incluido/a, y vuelve a certificar para cada una.",
  "List every person who can be recognized in these photos, you included. Each one must be an adult and have agreed in writing.":
    "Indica cada persona reconocible en estas fotos, tú incluido/a. Cada una debe ser mayor de edad y haber dado su acuerdo por escrito.",
  "Alias or name": "Alias o nombre",
  "This is me": "Soy yo",
  "Adult (18 or older)": "Mayor de edad (18 años o más)",
  "Gave written consent": "Ha dado su consentimiento por escrito",
  "Remove": "Quitar",
  "+ Add a person": "+ Añadir una persona",
  "Release stored (encrypted) ✓": "Autorización guardada (cifrada) ✓",
  "Signed releases": "Autorizaciones firmadas",
  "Optional: attach the release each person signed (PDF, JPEG or PNG, 10 MB max). It is encrypted as soon as it arrives; only a moderator can open it, with a reason, and every opening is recorded.":
    "Opcional: adjunta la autorización que firmó cada persona (PDF, JPEG o PNG, 10 MB máx.). Se cifra en cuanto llega; solo un moderador puede abrirla, con un motivo, y cada apertura queda registrada.",
  "that's you": "eres tú",
  "{n} release on file": "{n} autorización guardada",
  "{n} releases on file": "{n} autorizaciones guardadas",
  "no release yet": "ninguna autorización por ahora",
  "Attach a release": "Adjuntar una autorización",

  // Moderación
  "Model release opened": "Autorización firmada abierta",
  "Why do you open this release? (recorded in the journal)": "¿Por qué abres esta autorización? (queda en el registro)",
  "No one listed as depicted (submitted before the list existed).": "Nadie indicado (colección enviada antes de que existiera la lista).",
  "the creator": "el creador o la creadora",
  "adult, consent certified": "mayor de edad, consentimiento certificado",
  "NOT certified": "NO certificado",
  "certified {date}": "certificado el {date}",
  "Open release": "Abrir la autorización",
  "opened {n} time": "abierta {n} vez",
  "opened {n} times": "abierta {n} veces",
};

export default modelReleases;
