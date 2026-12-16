# Minimal Tor client for Atalaia's dark-web sources. Built here rather than
# pulled from a third-party image, so what runs is what this file says.
FROM alpine:3.22

RUN apk add --no-cache tor \
 && mkdir -p /var/lib/tor \
 && chown -R tor:root /var/lib/tor \
 && chmod 700 /var/lib/tor

COPY docker/tor/torrc /etc/tor/torrc

USER tor
EXPOSE 9050

# No HEALTHCHECK: an open SOCKS port says nothing about circuits. The API's
# /health asks check.torproject.org through it instead (`tor` field).

CMD ["tor", "-f", "/etc/tor/torrc"]
