# Monto

La cuenta clara entre dos personas.

Sirve para llevar lo que le vas debiendo y lo que ya le pagaste a alguien que
trabaja por hora: cargás las **horas** (la app las multiplica por el valor hora),
los **gastos** que puso de su bolsillo, y los **pagos** que le hiciste. Arriba de
todo ves si le debés o si pagaste de más.

**Online:** <https://carlinifederico.github.io/monto/>

Andá al link desde el celular y tocá *Compartir → Agregar a pantalla de inicio*:
queda como una app, abre a pantalla completa y funciona aunque no haya señal.

---

## Cómo se usa

- **Trabajo** — horas × valor hora. El valor hora sale de los ajustes, pero lo
  podés cambiar en cada carga. Cada movimiento se guarda con el valor que tenía
  ese día, así que si mañana aumenta, lo viejo no se toca.
- **Gasto** — un monto suelto que puso ella (el super, los remedios del gato).
- **Pago** — la plata que le diste. Es lo único que baja el saldo.

Todo movimiento lleva descripción y fecha, y la lista se ordena sola por fecha,
agrupada por mes.

## Compartirla con la otra persona

1. *Ajustes → Invitar por mail de Google* → poné su mail.
2. Pasale el link.
3. Cuando entre con ese mail, se suma sola a la cuenta y ya puede ver y cargar.

No hace falta tocar nada en la consola de Firebase. Si te arrepentís, en la misma
pantalla podés cancelar la invitación.

## Lo que hace que no se pierda nada

- **La plata se guarda en centavos enteros.** Nunca en decimales: sumar `0.1 + 0.2`
  en binario da `0.30000000000000004`, y una cuenta de plata no puede permitirse eso.
- **Los movimientos no se borran.** Borrar marca el movimiento como borrado: sale
  de la lista y del saldo, pero sigue estando.
- **Hay un registro append-only.** Cada carga, edición y borrado escribe un renglón
  en `log`, que las reglas de Firestore dejan crear y leer pero **nunca** editar ni
  borrar. Eso es *Ver historial completo*.
- **Movimiento y registro se escriben juntos**, en un mismo `writeBatch`: o entran
  los dos o no entra ninguno.
- **Funciona sin señal.** Firestore guarda todo en el teléfono y sincroniza cuando
  vuelve la conexión.
- **Las reglas validan la forma de los datos** (tipos, signos, largos), así que ni
  un bug del cliente puede escribir basura en la base.

---

## Para desarrollar

Es un sitio estático: HTML, CSS y JS a secas, sin build step ni dependencias.

```bash
python -m http.server 8000    # o: npx serve .
```

Y abrir <http://localhost:8000> (no sirve abrir el `index.html` con doble clic:
usa módulos ES). `localhost` ya está habilitado en Firebase.

| Archivo | Qué es |
|---|---|
| `index.html` | Las pantallas |
| `styles.css` | El diseño (claro y oscuro automáticos) |
| `app.js` | Toda la lógica |
| `firebase-config.js` | Claves del proyecto Firebase — públicas por diseño |
| `firestore.rules` | La seguridad de verdad |
| `sw.js`, `manifest.webmanifest`, `icon*` | Para que ande como app en el celular |

### Backend

Firebase, proyecto **`monto-6bf47`**, ya configurado:

- Auth con Google habilitado, dominios `localhost` y `carlinifederico.github.io`.
- Firestore en `southamerica-east1`, modo producción.
- Reglas publicadas desde `firestore.rules`.

Si tocás `firestore.rules`, hay que republicarlas en
*Firebase console → Firestore → Rules*.

### Datos

```
accounts/{id}
  name, rateCents, currency, memberUids[], invitedEmails[],
  members{ uid: {name, email, photo} }, createdBy, createdAt

accounts/{id}/entries/{id}
  kind: "trabajo" | "gasto" | "pago"
  amountCents   (+ suma a lo que debés, − lo baja)
  hours, rateCents        (solo en "trabajo")
  description, date, createdBy, createdAt, deletedAt

accounts/{id}/log/{id}    append-only
  action, entryId, snapshot, prev, byUid, byName, at
```

### Publicar

GitHub Pages sirve la rama `main` desde la raíz. Un `git push` alcanza; en un
minuto está arriba.
