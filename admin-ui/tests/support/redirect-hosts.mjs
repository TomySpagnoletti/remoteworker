import tls from "node:tls"

const hosts = JSON.parse(process.env.REDIRECTED_HOSTS ?? "null")
if (hosts === null || typeof hosts !== "object" || Object.values(hosts).some((port) => !Number.isInteger(port))) throw new Error("REDIRECTED_HOSTS must map each redirected host to a local port")

const connect = tls.connect
tls.connect = (options, ...rest) => connect(typeof options === "object" && Object.hasOwn(hosts, options.host) ? { ...options, host: "127.0.0.1", port: hosts[options.host], servername: options.host } : options, ...rest)
