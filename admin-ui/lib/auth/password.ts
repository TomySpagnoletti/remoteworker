import "server-only"
import { verify } from "@node-rs/argon2"

export function verifyPassword(hash: string, password: string): Promise<boolean> {
  return verify(hash, password)
}
