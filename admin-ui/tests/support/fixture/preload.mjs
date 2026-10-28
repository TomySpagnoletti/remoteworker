import fs from "node:fs"

const root = process.env.FIXTURE_HOST
const dirs = JSON.parse(process.env.FIXTURE_REDIRECTED_DIRS ?? "null")
if (!root || !Array.isArray(dirs)) throw new Error("FIXTURE_HOST and FIXTURE_REDIRECTED_DIRS must be set")

const redirect = (path) => (typeof path === "string" && dirs.some((dir) => path === dir || path.startsWith(`${dir}/`)) ? `${root}${path}` : path)
const readFile = fs.promises.readFile
fs.promises.readFile = (path, ...rest) => readFile(redirect(path), ...rest)
