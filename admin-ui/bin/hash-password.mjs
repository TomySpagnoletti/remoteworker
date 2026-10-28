import { readFileSync } from "node:fs"
import { hash } from "@node-rs/argon2"

const password = readFileSync(0, "utf8").replace(/\r?\n$/, "")
if (password.length < 12) {
  process.stderr.write("password must be at least 12 characters\n")
  process.exit(1)
}
process.stdout.write(`${await hash(password)}\n`)
