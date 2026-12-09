{ config, lib, pkgs, pkgsUnstable, llmAgents, aiNerv, termworks, ... }:

let
  agents = llmAgents.packages.${pkgs.stdenv.hostPlatform.system};
  nerv = aiNerv;
  work = termworks.work.packages.${pkgs.stdenv.hostPlatform.system}.work or null;
in
{
  options.bresilla.programs.agents.enable = lib.mkEnableOption "coding agents" // {
    default = true;
  };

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
      agents.beads
      agents.voxtype

      nerv.magi
      nerv.casper
      nerv.melchior
      nerv.balthasar
    ] ++ lib.optional (!config.services.ollama.enable) pkgsUnstable.ollama;

    # Skills, agent profiles and rules come from the work server (work.bresilla.com), edited
    # there: `work skill pull` links the skills into every coding tool, `work agent pull` writes
    # each agent for every tool installed, `work rules pull` the global rules and each project's
    # AGENTS.md. A machine not logged in (work server login URL) waits.
    systemd.user.services.work-sync = lib.mkIf (work != null) {
      description = "Skills, agents and rules from the work server";
      after = [ "network-online.target" ];
      # The system's and the user's programs too: a coding tool found only by its program counts.
      path = [ work pkgs.git pkgs.curl pkgs.coreutils "/run/current-system/sw" "/etc/profiles/per-user/${config.bresilla.user.name}" ];
      serviceConfig = { Type = "oneshot"; TimeoutStartSec = "5min"; };
      script = ''
        data=''${XDG_DATA_HOME:-$HOME/.local/share}
        if [ ! -s "$data/work/server.json" ] && [ ! -s "$data/wing/server.json" ] && [ ! -d "$data/work/vault" ]; then
          echo "not configured: work init --git URL  or  work server login https://work.bresilla.com"
          exit 0
        fi
        if work sync --help 2>&1 | grep -q "sync vault or server"; then
          work sync --pull --quiet
        else
          work skill pull --quiet
          if work agent list > /dev/null 2>&1; then
            work agent pull > /dev/null
          fi
          if work rules list > /dev/null 2>&1; then
            work rules pull --quiet
          fi
        fi
      '';
    };
    systemd.user.timers.work-sync = lib.mkIf (work != null) {
      wantedBy = [ "timers.target" ];
      timerConfig = { OnStartupSec = "1min"; OnUnitActiveSec = "30min"; RandomizedDelaySec = "2min"; };
    };

    # The shared Ollama server on lama, reachable over the VPN only; workstations run their own.
    environment.sessionVariables.OLLAMA_HOST = lib.mkDefault "lama.netbird:11434";
  };
}
