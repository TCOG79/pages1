/*
 * Test stand-in for an attacker-controlled resolver.
 *
 * Node's dns.lookup (lib/dns.js → uv_getaddrinfo) and the later
 * net.connect lookup both call libc getaddrinfo. This library answers
 * those calls for hostnames listed in SSRF_DNS. The address string is
 * handed to the real getaddrinfo with AI_NUMERICHOST, so libc builds the
 * sockaddr and Node's uv_inet_ntop produces the text the private-address
 * check actually sees.
 *
 * SSRF_DNS is a comma-separated list of host=address pairs.
 * If address contains '>', the left side is returned when AI_ADDRCONFIG
 * is clear (dns.lookup with the script's default hints) and the right
 * side is returned when AI_ADDRCONFIG is set (net.connect on Linux).
 * Example: rebind.example=203.0.113.10>::ffff:169.254.169.254
 */
#define _GNU_SOURCE
#include <arpa/inet.h>
#include <dlfcn.h>
#include <netdb.h>
#include <string.h>
#include <stdlib.h>

static int (*real_getaddrinfo)(const char *, const char *, const struct addrinfo *, struct addrinfo **) = NULL;

static int override_address(const char *node, int flags, char *out, size_t outlen) {
	const char *spec = getenv("SSRF_DNS");
	if (!node || !spec || outlen == 0) return 0;

	size_t nlen = strlen(node);
	const char *p = spec;
	while (*p) {
		const char *comma = strchr(p, ',');
		size_t len = comma ? (size_t)(comma - p) : strlen(p);
		const char *eq = memchr(p, '=', len);
		if (eq && (size_t)(eq - p) == nlen && strncmp(p, node, nlen) == 0) {
			const char *val = eq + 1;
			size_t vlen = len - (size_t)(val - p);
			const char *sep = memchr(val, '>', vlen);
			const char *chosen = val;
			size_t chosen_len = vlen;
			if (sep) {
				if (flags & AI_ADDRCONFIG) {
					chosen = sep + 1;
					chosen_len = vlen - (size_t)(chosen - val);
				} else {
					chosen_len = (size_t)(sep - val);
				}
			}
			if (chosen_len == 0 || chosen_len >= outlen) return 0;
			memcpy(out, chosen, chosen_len);
			out[chosen_len] = '\0';
			return 1;
		}
		if (!comma) break;
		p = comma + 1;
	}
	return 0;
}

int getaddrinfo(const char *node, const char *service, const struct addrinfo *hints, struct addrinfo **res) {
	if (!real_getaddrinfo) {
		real_getaddrinfo = dlsym(RTLD_NEXT, "getaddrinfo");
	}

	char addr[128];
	int flags = hints ? hints->ai_flags : 0;
	if (!override_address(node, flags, addr, sizeof(addr))) {
		return real_getaddrinfo(node, service, hints, res);
	}

	struct addrinfo forwarded;
	memset(&forwarded, 0, sizeof(forwarded));
	if (hints) forwarded = *hints;
	forwarded.ai_flags = (forwarded.ai_flags | AI_NUMERICHOST) & ~AI_ADDRCONFIG;
	return real_getaddrinfo(addr, service, &forwarded, res);
}
