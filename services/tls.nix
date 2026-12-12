# Shared Caddy package (Cloudflare DNS-01) and dual-issuer TLS block:
# Let's Encrypt primary via Cloudflare DNS-01, internal step-ca fallback.
{ pkgs }:
let
  caddyPackage = pkgs.caddy.withPlugins {
    plugins = [ "github.com/caddy-dns/cloudflare@v0.2.4" ];
    hash = "sha256-tubXIDCJnO2mvdnPlZclwDhNGaeeYLSt7lnni3+pXDo=";
  };
  acmeEnvFile = "/var/lib/acme/cloudflare.env";
  # Valid-shape fallback so Caddy provisions cleanly and falls back to step-ca before a token is installed.
  dummyToken = "0000000000000000000000000000000000000000";
  tlsBlock = ca:
    if ca == null then
      "tls internal"
    else ''
      tls {
        issuer acme {
          dir https://acme-v02.api.letsencrypt.org/directory
          dns cloudflare {env.CF_API_TOKEN}
          propagation_delay 10s
          resolvers 1.1.1.1 9.9.9.9
        }
        issuer acme {
          dir ${ca.directory}
          trusted_roots ${ca.root}
          disable_http_challenge
        }
      }
    '';
in {
  inherit caddyPackage acmeEnvFile dummyToken tlsBlock;
}
