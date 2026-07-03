// Configuración de Firebase.
// Estos valores son PÚBLICOS por diseño (van en el navegador): la seguridad
// de los datos la dan las reglas de Firestore (ver firestore.rules), no estas claves.
//
// Cómo obtenerlos:
// 1. Entrá a https://console.firebase.google.com y creá un proyecto.
// 2. Agregá una app Web (ícono </>). Firebase te muestra un objeto "firebaseConfig".
// 3. Copiá esos valores acá abajo, reemplazando los "REEMPLAZAR_...".
//
// Ver README.md para el paso a paso completo (Auth con Google + Firestore).

export const firebaseConfig = {
  apiKey: "REEMPLAZAR_API_KEY",
  authDomain: "REEMPLAZAR_PROYECTO.firebaseapp.com",
  projectId: "REEMPLAZAR_PROYECTO",
  storageBucket: "REEMPLAZAR_PROYECTO.appspot.com",
  messagingSenderId: "REEMPLAZAR_SENDER_ID",
  appId: "REEMPLAZAR_APP_ID"
};
