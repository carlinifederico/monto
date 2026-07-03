# 💸 MONTO

App muy simple para llevar la **cuenta corriente** entre dos personas: cargás
**gastos** (suman) y **pagos devueltos** (restan), y ves el **balance** de cada cuenta.
Pensada para el celular, funciona desde un link, y guarda todo en la nube (Firebase)
sincronizado entre tus dispositivos.

- Varias cuentas/proyectos (ej: *Carmen*, *Viaje*, *Casa*).
- Login con Google (tus datos quedan protegidos a tu cuenta).
- Balance en pesos argentinos, en vivo.

---

## 1. Setup de Firebase (una sola vez)

La app necesita un proyecto de Firebase gratuito.

1. Entrá a <https://console.firebase.google.com> y **creá un proyecto** (nombre libre, ej. `monto`).
2. **Authentication** → *Get started* → pestaña *Sign-in method* → habilitá **Google** → *Guardar*.
3. **Firestore Database** → *Create database* → modo **producción** → elegí una región (ej. `southamerica-east1`).
4. En Firestore → pestaña **Rules**, pegá el contenido de [`firestore.rules`](./firestore.rules) y *Publicar*.
5. **Project settings** (⚙️) → *Your apps* → ícono **Web** `</>` → registrá la app. Firebase te muestra un objeto `firebaseConfig`.
6. Copiá esos valores en [`firebase-config.js`](./firebase-config.js), reemplazando los `REEMPLAZAR_...`.
7. **Authentication → Settings → Authorized domains**: agregá el dominio donde publiques
   (para GitHub Pages es `TU-USUARIO.github.io`). `localhost` ya viene habilitado para probar local.

## 2. Probar en local

Como usa módulos ES, servilo por HTTP (no abras el `index.html` con doble clic):

```bash
# con Python
python -m http.server 8000
# o con Node
npx serve .
```

Abrí <http://localhost:8000> y logueate con Google.

## 3. Publicar en GitHub Pages

El sitio es estático (solo HTML/CSS/JS), así que Pages lo sirve tal cual:

1. Subí el repo a GitHub.
2. *Settings → Pages → Build and deployment → Source: Deploy from a branch*.
3. Branch: `main`, carpeta `/ (root)` → *Save*.
4. En un rato queda online en `https://TU-USUARIO.github.io/monto/`.
5. Volvé al paso 1.7 y agregá ese dominio a los *Authorized domains* de Firebase.

---

## Cómo funciona

- Cada **cuenta** es un documento en `accounts`, con un array `members` (los UID que pueden verla).
- Cada **movimiento** vive en `accounts/{id}/entries`, con un `amount` **con signo**:
  gasto = positivo, pago devuelto = negativo. El **balance** es la suma de todos.
- La seguridad la dan las reglas de Firestore: solo los `members` de una cuenta acceden a ella.

## Compartir con otra persona (a futuro)

Que la otra persona entre una vez con su Google al link (para generar su UID), y sumá
su UID al array `members` de la cuenta que quieras compartir (desde la consola de Firestore,
o con la pantalla de "invitar" que se puede agregar más adelante).
