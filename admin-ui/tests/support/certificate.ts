import { execFileSync } from "node:child_process"
import { join } from "node:path"

export function certificate(dir: string, name: string, ...names: string[]) {
  execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "2", "-subj", `/CN=${names[0]}`, "-addext", `subjectAltName=${names.map((dns) => `DNS:${dns}`).join(",")}`, "-keyout", join(dir, `${name}.key`), "-out", join(dir, `${name}.crt`)], { stdio: "ignore" })
}
