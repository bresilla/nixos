{ config, lib, pkgs, llmAgents, aiNerv, ... }:

let
  agents = llmAgents.packages.${pkgs.stdenv.hostPlatform.system};
  nerv = aiNerv;
  # Ollama's API for DeepSeek on lama's ds4-server, next to lama's own models.
  ollama-ds4 = pkgs.writers.writePython3Bin "ollama-ds4" {
    flakeIgnore = [ "E127" "E128" "E401" "E501" "W503" ];
  } (builtins.readFile ./ollama-ds4.py);
in
{
  options.bresilla.programs.agents.enable = lib.mkEnableOption "coding agents" // {
    default = true;
  };
  options.bresilla.programs.agents.ds4Bridge = lib.mkEnableOption "ollama-ds4 as a service on port 11435, over NetBird only";

  # llm-agents come from its own nixpkgs so they match cache.numtide.com;
  # nerv tools are ai-nerv's pinned static builds fetched by the updater.
  config = lib.mkIf config.bresilla.programs.agents.enable {
    # nerv tools are null until the updater has fetched their pins.
    environment.systemPackages = builtins.filter (p: p != null) [
      agents.pi
      agents.maki
      agents.prime-agent
      agents.opencode2
      agents.codex
      agents.grok
      agents.muse-code
      agents.claude-code
      agents.antigravity-cli

      agents.tokscale
      agents.voxtype

      nerv.magi
      nerv.casper
      nerv.melchior
      nerv.balthasar

      ollama-ds4
    ] ++ lib.optional (!config.services.ollama.enable) pkgs.ollama-cpu;

    # lama's Ollama models and DeepSeek, reachable over the VPN only; workstations run their own.
    environment.sessionVariables.OLLAMA_HOST = lib.mkDefault "lama.netbird:11435";

    networking.firewall.interfaces.netbird0.allowedTCPPorts =
      lib.mkIf config.bresilla.programs.agents.ds4Bridge [ 11435 ];
    systemd.services.ollama-ds4 = lib.mkIf config.bresilla.programs.agents.ds4Bridge {
      description = "Ollama API for ds4-server and the local Ollama";
      wantedBy = [ "multi-user.target" ];
      after = [ "network.target" ];
      serviceConfig = {
        ExecStart = "${lib.getExe ollama-ds4} --listen 0.0.0.0:11435 --ollama http://127.0.0.1:11434 --file /opt/ds4/ds4flash.gguf";
        DynamicUser = true;
        Restart = "always";
        RestartSec = 2;
      };
    };
  };
}
