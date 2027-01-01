{ config, lib, pkgs, ... }:

let
  # Ollama's API for DeepSeek on ds4-server, next to a real Ollama's models.
  ollama-ds4 = pkgs.writers.writePython3Bin "ollama-ds4" {
    flakeIgnore = [ "E127" "E128" "E401" "E501" "W503" ];
  } (builtins.readFile ./ollama-ds4.py);
  dir = "/opt/ds4";
  server = lib.concatStringsSep " " [
    "${dir}/ds4-server --cuda --ctx 32768"
    "--dspark --mtp-model gguf/DeepSeek-V4-Flash-DSpark-support-0731.gguf"
  ];
in
{
  options.bresilla.programs.agents.ds4Bridge = lib.mkEnableOption "DeepSeek on demand on port 11435, over NetBird only";

  config = lib.mkMerge [
    (lib.mkIf config.bresilla.programs.agents.enable {
      environment.systemPackages = [ ollama-ds4 ];
    })
    (lib.mkIf config.bresilla.programs.agents.ds4Bridge {
      networking.firewall.interfaces.netbird0.allowedTCPPorts = [ 11435 ];
      # Starts ds4-server on the first request and stops it after ten idle minutes.
      systemd.services.ollama-ds4 = {
        description = "Ollama API for DeepSeek and the local Ollama";
        wantedBy = [ "multi-user.target" ];
        after = [ "network.target" ];
        environment.HOME = "/var/lib/ollama-ds4";
        serviceConfig = {
          ExecStart = lib.escapeShellArgs [
            (lib.getExe ollama-ds4) "--listen" "0.0.0.0:11435" "--ollama" "http://127.0.0.1:11434"
            "--file" "${dir}/ds4flash.gguf" "--run" server
          ];
          DynamicUser = true;
          StateDirectory = "ollama-ds4";
          Restart = "always";
          RestartSec = 2;
        };
      };
    })
  ];
}
