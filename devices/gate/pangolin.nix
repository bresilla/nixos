{ lib, pkgs, ... }:
let
  recipients = lib.escapeShellArgs (lib.concatMap (r: [ "-r" r ]) (import ../../shared/users/recipients.nix));
  secret = "/var/lib/pangolin-secrets/server.env";
in {
  services.pangolin = {
    enable = true;
    package = import ../../services/pangolin { inherit pkgs; };
    baseDomain = "bresilla.com";
    dashboardDomain = "gate.bresilla.com";
    letsEncryptEmail = "trim.bresilla@gmail.com";
    environmentFile = secret;
    openFirewall = true;
    settings.flags = {
      require_setup_token = true;
      disable_signup_without_invite = true;
    };
  };
  services.traefik.staticConfigOptions.entryPoints = {
    web.address = lib.mkForce "179.67.215.154:80";
    websecure.address = lib.mkForce "179.67.215.154:443";
  };
  networking.firewall.allowedUDPPorts = [ 21820 ];
  systemd.services.pangolin-key-backup = {
    description = "Encrypt Gerbil's tunnel identity for gopass";
    wantedBy = [ "multi-user.target" ];
    after = [ "gerbil.service" ];
    requires = [ "gerbil.service" ];
    path = with pkgs; [ age age-plugin-yubikey coreutils ];
    serviceConfig.Type = "oneshot";
    script = ''
      umask 077
      age ${recipients} -o /var/lib/pangolin-backup/gerbil.age.new /var/lib/pangolin/config/key
      chmod 0644 /var/lib/pangolin-backup/gerbil.age.new
      mv -T /var/lib/pangolin-backup/gerbil.age.new /var/lib/pangolin-backup/gerbil.age
    '';
  };
  systemd.services.pangolin-secret = {
    before = [ "pangolin.service" "gerbil.service" ];
    requiredBy = [ "pangolin.service" "gerbil.service" ];
    path = with pkgs; [ openssl age age-plugin-yubikey coreutils ];
    serviceConfig = { Type = "oneshot"; RemainAfterExit = true; UMask = "0077"; };
    script = ''
      set -o pipefail
      install -d -m 0700 /var/lib/pangolin-secrets
      install -d -m 0755 /var/lib/pangolin-backup
      if ! test -s ${secret}; then
        { printf 'SERVER_SECRET='; openssl rand -hex 32; } > ${secret}.new
        mv -T ${secret}.new ${secret}
      fi
      age ${recipients} -o /var/lib/pangolin-backup/server.age.new ${secret}
      chmod 0644 /var/lib/pangolin-backup/server.age.new
      mv -T /var/lib/pangolin-backup/server.age.new /var/lib/pangolin-backup/server.age
    '';
  };
}
