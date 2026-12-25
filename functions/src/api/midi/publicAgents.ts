import dns from "node:dns"
import http from "node:http"
import https from "node:https"
import net from "node:net"
import ipaddr from "ipaddr.js"

/** False for loopback, private, link-local and other addresses with a special use */
export const isPublicAddress = (address: string): boolean =>
  // process turns an IPv4 address that is written as IPv6 back into IPv4
  ipaddr.process(address).range() === "unicast"

/**
 * Agents that only connect to allowed addresses. The address is checked when
 * connecting, so this also covers redirects and names that resolve to another
 * address the next time.
 */
export const createRestrictedAgents = (
  isAllowed: (address: string) => boolean,
) => {
  const check = (address: string) =>
    isAllowed(address)
      ? null
      : new Error(`Connections to ${address} are not allowed`)

  const lookup: net.LookupFunction = (hostname, options, callback) =>
    dns.lookup(hostname, { ...options, all: true }, (error, addresses) => {
      const failure =
        error ??
        addresses.map(({ address }) => check(address)).find((e) => e !== null)
      const [first] = addresses ?? []
      if (failure || first === undefined) {
        callback(failure ?? new Error(`${hostname} has no address`), "", 0)
      } else if (options.all) {
        callback(null, addresses)
      } else {
        callback(null, first.address, first.family)
      }
    })

  // A host that is an address already is not looked up
  const checkHost = (host: string | null | undefined) => {
    const error = host && net.isIP(host) ? check(host) : null
    if (error !== null) {
      throw error
    }
  }

  class HttpAgent extends http.Agent {
    override createConnection(
      ...[options, callback]: Parameters<http.Agent["createConnection"]>
    ) {
      checkHost(options.host)
      return super.createConnection({ ...options, lookup }, callback)
    }
  }

  class HttpsAgent extends https.Agent {
    override createConnection(
      ...[options, callback]: Parameters<https.Agent["createConnection"]>
    ) {
      checkHost(options.host)
      return super.createConnection({ ...options, lookup }, callback)
    }
  }

  return { httpAgent: new HttpAgent(), httpsAgent: new HttpsAgent() }
}
