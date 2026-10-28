import next from "next"
import { APP_HOSTNAME, appServer } from "./lib/app-server.mjs"

const port = Number(process.env.PORT)
if (!Number.isInteger(port) || port <= 0) throw new Error("PORT missing or invalid")
const app = next({ dev: false, hostname: APP_HOSTNAME, port })
await app.prepare()
appServer(app.getRequestHandler()).listen(port, APP_HOSTNAME)
