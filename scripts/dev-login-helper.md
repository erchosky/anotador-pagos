Development login (local auth provider):

  OWNER   usuario: owner    contraseña: desarrollo-local-2026   (owner@local.test)
  CLIENT  usuario: cliente  contraseña: desarrollo-local-2026   (cliente@local.test)

People sign in with the username; the email only identifies the account. Re-run
`pnpm db:seed` to rebuild the dataset; existing sessions become invalid because
the seed recreates the users.
