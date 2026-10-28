import { createServer } from "node:http"
import { forwardWithIdentity } from "./identity-proxy-server.mjs"

const listen = Number(process.env.IDENTITY_PROXY_PORT)
const target = Number(process.env.IDENTITY_PROXY_TARGET)
const login = process.env.IDENTITY_PROXY_LOGIN
if (!Number.isInteger(listen) || !Number.isInteger(target) || !login) throw new Error("IDENTITY_PROXY_PORT, IDENTITY_PROXY_TARGET and IDENTITY_PROXY_LOGIN are required")

createServer({ requestTimeout: 0 }, forwardWithIdentity(target, login)).listen(listen, "127.0.0.1")
