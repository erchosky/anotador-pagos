# UX_FLOWS

> **V1 scope (2026-09-16)**
> - Two fixed accounts: OWNER + CLIENT
> - Invitations: OUT OF V1 / dormant
> - Payment proposals: OUT OF V1 / dormant
> - Payments are recorded by OWNER after external receipt
> - Payment confirmations are optional evidence after payment registration


UI copy is Spanish; identifiers are English. Every flow lists the server
operation it triggers (see FINANCE_MODEL §5).

## 1. Navigation

**OWNER — phone:** `Inicio · Semanas · Pagos · Finanzas · Más`
**OWNER — desktop:** the same five in the sidebar (Inicio, Semanas, Pagos,
Finanzas, Informes), plus a quiet group pinned to the bottom (Avisos, Ajustes).
**CLIENT — phone:** `Inicio · Semanas · Avisos · Perfil`
**Quick actions (OWNER):** `Registrar → Pago · Gasto · Ingreso · Transferir`

Everything advanced — refunds, voids, reconciliation, manual allocation, the
audit trail, the catalogues — lives behind `Más opciones`, a confirmation, or
`Ajustes → Avanzado`. It is reachable in two taps and in the way of nothing.

## 2. Publish a week (§255)

```
Semanas → [semana actual] → Editar informe
  add blocks (texto, imagen, enlace, adjunto…)   → autosave draft (version++)
  Vista previa como CLIENT                       → client_* projection, read-only
  Publicar semana                                → publish_weekly_report()
     ├─ creates immutable version v1
     ├─ freezes attachment versions
     ├─ audit week.published
     └─ notification WEEK_PUBLISHED → CLIENT
Later edits → badge "Cambios sin publicar" → Publicar cambios → v2 (v1 SUPERSEDED)
Retirar publicación → confirm dialog → status WITHDRAWN + audit + notification
```
Conflict: if another device saved meanwhile, the editor shows
*"Este informe se ha modificado desde otro dispositivo"* with **Recargar** /
**Ver diferencias**; nothing is overwritten.

## 3. Register a payment (§256–§258)

```
+ Pago
  Importe · Fecha · Método · Cuenta destino · Referencia · Notas · Comprobante
  → preview of automatic allocation:
        Semana 18–24 ago    75,00 €
        Semana 25–31 ago    75,00 €
        Sin asignar          0,00 €
     [Editar asignación]  → per-week amount inputs with live remaining
  [ Registrar pago ]  ← the one primary action; the money has already arrived
  Confirmar (only when a warning fired: duplicate or overpay) → record_payment(idempotency_key)
  Success → "Pago registrado" → /pagos/[id] with «Solicitar confirmación» (3b)
```
No optimistic success: the confirmation appears only after the server responds
(§160). There is no «Enviar al cliente para que lo confirme» and no «Registrar
sin confirmar»: recording is the flow, not the exception. Payment proposals
are OUT OF V1 / dormant.

## 3b. Ask the CLIENT to confirm a payment

```
Pago → bloque "Sin confirmar" → Solicitar confirmación
  → link shown once, with a copy button:
        .../cliente/confirmar/{token}
  Reload → "Pendiente de confirmar · Caduca el 9 sep"  [Revocar solicitud]
  Once signed → "Confirmado por Marta · 26/08/2026 18:04"  [Ver]
```
The CLIENT's side:
```
(link) → if not logged in: /entrar?next=… and back to the same link
  Confirmación de pago
     75,00 €  ·  PayPal  ·  26/08/2026
     Semanas cubiertas: 18–24 ago · 25–31 ago
     [ Área de firma — "Firma aquí con el dedo" ]  [Borrar y repetir]
     [x] Confirmo que he revisado la información…
     [ Confirmar ]           ← disabled until both are done
  → "Pago confirmado" (reopening the link shows this, never the form again)
```
Nothing about the money changes: the weeks, the balances and the ledger are
identical before and after (BR-100).

## 4. Refund (§259)

```
Pago → ⋯ → Reembolsar
  Importe (≤ importe no reembolsado) · Fecha · Motivo
  Preview: which allocations will be reversed and which weeks change status
  Confirm dialog → record_refund()
```

## 5. Expense (§261)

```
+ Gasto
  Importe · Cuenta · Fecha · Categoría · Descripción
  Financiación:  ● Automática (FIFO)   ○ Manual
       Automática shows: "15,00 € Trabajo CLIENT · 5,00 € Twitch"
       Manual opens per-source amount editor with available balances
  Más opciones: notas, adjunto
  Guardar → record_expense()
```

## 6. Confirm Twitch income — retired (0038)

This flow no longer exists in the interface: the OWNER's other income is out
of scope (BUSINESS_RULES BR-80). No card, no form, no expectation to confirm
or skip. Income recorded before 0038 keeps its source and still counts.

## 7. Transfer (§262)

```
Finanzas → Transferir
  Origen · Destino · Importe · Fecha · Notas
  Preview: "Se moverán 60,00 € de Twitch y 40,00 € de Trabajo CLIENT"
  Confirmar → record_transfer()
```

## 8. Reconcile (§97)

```
Cuenta → Conciliar
  Saldo real  → difference computed
  Motivo
  Confirmar → reconcile_account() → ADJUSTMENT + audit
```

## 9. Pause the agreement (§263)

```
Ajustes → Acuerdo → Pausar
  Desde · Hasta · Motivo ("Vacaciones")
  Info: "No se generarán semanas facturables en este periodo."
  Confirmar → audit agreement.paused
```

## 10. Change the rate (§264)

```
Ajustes → Acuerdo → Tarifa
  Nueva tarifa 90,00 € · Efectiva desde 01/12
  Warning: "Las semanas anteriores mantienen 75,00 €."
  Confirmar → close current rate row + insert new one + audit rate.changed
```

## 11. Close the month (§265)

```
Informes → Cierre mensual → Agosto 2026
  Preview:
     Profesional: generado / cobrado / pendiente / semanas
     Personal:    ingresos / gastos / neto
     Desglose:    fuentes · cuentas · categorías
  Cerrar mes → close_month() → snapshot + audit
  Reabrir (solo OWNER, con motivo) → reopen_month()
```

## 12. Create the two accounts

Two fixed accounts, both created from the server. Invitations are OUT OF V1 /
dormant: `Ajustes → Personas` lists the two accounts and offers nothing else.

```
pnpm account:create --role owner  --email … --username … --password … --name …
   → auth user + workspace + catalogues + agreement + first rate
pnpm account:create --role client --email … --username … --password … --name …
   → auth user + CLIENT membership, linked to the agreement
```

`Ajustes → Personas` shows both: name, email, role, state. It manages nothing,
because there is nothing to manage.

## 13. CLIENT experience (§266)

```
Inicio
   AGOSTO
   Generado   300,00 €
   Cobrado    225,00 €
   Pendiente   75,00 €
   [progress bar]
   Última semana publicada  →  card with excerpt
Semanas → list by month → detail (content, shared files, comments, reactions)
Avisos → notifications
```
CLIENT actions: read, comment, react, open shared attachment, confirm a payment
the OWNER asked them to confirm, change password.

## 14. Cross-cutting states (every screen, §200)

Loading (skeleton) · Empty (Spanish sentence + primary action) · Error (friendly
message + retry + correlation id) · Success · Permission denial (redirect, no
data) · long content · large amounts (`1.234.567,89 €`) · light/dark ·
mobile/tablet/desktop · keyboard · reduced motion · slow network.
