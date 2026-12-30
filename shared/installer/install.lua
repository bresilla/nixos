-- Run by install.sh with the normal Oslo release and terminal stdin.
local ui = oslo.ui
local function die(message) error(message, 0) end
local function run(argv, capture)
  -- Keep diagnostics and build progress visible while reading stdout results.
  argv.capture_out = capture or false
  local result = oslo.run(argv)
  if not result.ok then
    die(argv[1] .. " failed (" .. result.status .. "): " .. (result.err ~= "" and result.err or "see terminal output"))
  end
  return result.out
end
local function run_quiet(argv)
  argv.capture_out = true
  argv.capture_err = true
  local result = oslo.run(argv)
  if not result.ok then
    if result.out ~= "" then io.stderr:write(result.out .. "\n") end
    if result.err ~= "" then io.stderr:write(result.err .. "\n") end
    die(argv[1] .. " failed (" .. result.status .. ")")
  end
  return result.out
end
local function spin_run(title, argv)
  local log = assert(oslo.fs.mktemp())
  local cmd = {"sh", "-c", 'log="$1"; shift; exec "$@" >"$log" 2>&1', "spin", log}
  for _, v in ipairs(argv) do table.insert(cmd, v) end
  local rc = ui.spin{title = title, command = cmd, quiet = true}
  if rc ~= 0 then
    local out = oslo.fs.read(log) or ""
    oslo.fs.remove(log)
    if out ~= "" then io.stderr:write(out .. "\n") end
    die(title .. " failed (" .. tostring(rc) .. ")")
  end
  oslo.fs.remove(log)
end
local function spin_capture(title, argv)
  local out_file = assert(oslo.fs.mktemp())
  local err_file = assert(oslo.fs.mktemp())
  local cmd = {"sh", "-c", 'out="$1"; err="$2"; shift 2; exec "$@" >"$out" 2>"$err"', "spin", out_file, err_file}
  for _, v in ipairs(argv) do table.insert(cmd, v) end
  local rc = ui.spin{title = title, command = cmd, quiet = true}
  local out = (oslo.fs.read(out_file) or ""):gsub("%s+$", "")
  local err = oslo.fs.read(err_file) or ""
  oslo.fs.remove(out_file)
  oslo.fs.remove(err_file)
  if rc ~= 0 then
    if out ~= "" then io.stderr:write(out .. "\n") end
    if err ~= "" then io.stderr:write(err .. "\n") end
    die(title .. " failed (" .. tostring(rc) .. ")")
  end
  return out
end
local function write(path, contents)
  local ok, message = oslo.fs.write(path, contents)
  if not ok then die(message) end
end
local function choose(header, items)
  local answer = ui.choose{header = header, items = items}
  if not answer then die("Cancelled; no disks were changed") end
  print(header .. ": " .. answer)
  return answer
end
local function input(prompt, default, validate)
  while true do
    local answer = ui.input{prompt = prompt .. ": ", default = default, required = true}
    if answer == nil then die("Cancelled; no disks were changed") end
    local ok, message = validate(answer)
    if ok then print(prompt .. ": " .. answer); return answer end
    print(message)
    default = answer
  end
end
local function quoted(text)
  -- Nix strings also interpolate ${...}, unlike JSON strings.
  return '"' .. text:gsub('\\', '\\\\'):gsub('"', '\\"'):gsub('%${', '\\${') .. '"'
end
local function main()
  local repo = arg[1]
  if not repo or not oslo.fs.exists(repo .. "/flake.nix") then die("Launch this through install.sh") end
  local caches = oslo.json.decode(assert(oslo.fs.read(repo .. "/shared/caches.json")))
  local roles = {"laptop", "workstation", "builder", "server", "phone", "handheld", "iot"}
  local function valid_role(role)
    for _, name in ipairs(roles) do if role == name then return true end end
    return false
  end
  -- This repo's own flake; without the flag a changed cache list stops at nix's y/N prompt.
  local function nix_argv(...)
    local argv = {"nix", "--extra-experimental-features", "nix-command flakes", "--accept-flake-config"}
    for _, value in ipairs({...}) do table.insert(argv, value) end
    return argv
  end
  local function nix(...)
    return run_quiet(nix_argv(...))
  end
  local function root_argv(argv)
    local out = {}
    if run_quiet({"id", "-u"}) ~= "0" then table.insert(out, "sudo") end
    for _, v in ipairs(argv) do table.insert(out, v) end
    return out
  end
  local function root(argv, capture)
    return run(root_argv(argv), capture)
  end
  local function refresh_inputs()
    spin_run("Refreshing flake inputs...", nix_argv("flake", "update", "--refresh", "--flake", "path:" .. repo))
  end
  local function pad_right(s, w)
    local sw = ui.width_of(s)
    return sw < w and (s .. string.rep(" ", w - sw)) or s
  end
  local function pad_left(s, w)
    local sw = ui.width_of(s)
    return sw < w and (string.rep(" ", w - sw) .. s) or s
  end
  local function show_package_changes(prev_system, next_system)
    if prev_system == "" or next_system == "" then return end
    if prev_system == next_system then
      print(ui.style("No package changes.", {fg = "bright_black"}))
      return
    end
    local diff_argv = nix_argv("store", "diff-closures", prev_system, next_system)
    diff_argv.capture_out = true
    diff_argv.capture_err = true
    local diff = oslo.run(diff_argv)
    if not diff.ok then return end
    local added, updated, removed = {}, {}, {}
    for raw in diff.out:gmatch("[^\n]+") do
      local line = raw:gsub("\27%[[%d;]*m", "")
      local name, before, after = line:match("^([^:]+): (.-) → (.+)$")
      if name then
        local ver, size = after:match("^(.-), ([+-]?[%d%.]+ [KMGTPE]?i?B)$")
        if not ver then ver, size = after, "" end
        if before == "∅" then
          added[#added + 1] = {op = "+", name = name, from = "—", to = ver, size = size}
        elseif ver == "∅" then
          removed[#removed + 1] = {op = "-", name = name, from = before, to = "—", size = size}
        else
          updated[#updated + 1] = {op = "~", name = name, from = before, to = ver, size = size}
        end
      end
    end
    local all = {}
    for _, list in ipairs({added, updated, removed}) do
      for _, item in ipairs(list) do all[#all + 1] = item end
    end
    if #all == 0 then
      print(ui.style("No package version changes.", {fg = "bright_black"}))
      return
    end
    local rows = {{
      " ",
      ui.style("PACKAGE", {fg = "cyan", bold = true}),
      ui.style("FROM", {fg = "cyan", bold = true}),
      ui.style("TO", {fg = "cyan", bold = true}),
      ui.style("SIZE", {fg = "cyan", bold = true}),
    }}
    for _, r in ipairs(all) do
      local color = r.op == "+" and "green" or (r.op == "-" and "red" or "yellow")
      local size_color = r.size:match("^%-") and "green" or (r.size ~= "" and "yellow" or "bright_black")
      rows[#rows + 1] = {
        ui.style(r.op, {fg = color, bold = true}),
        ui.style(r.name, {bold = true}),
        ui.style(r.from, {fg = r.op == "-" and "red" or "bright_black"}),
        ui.style(r.to, {fg = r.op == "-" and "bright_black" or color}),
        r.size ~= "" and ui.style(r.size, {fg = size_color}) or "",
      }
    end
    local widths = {0, 0, 0, 0, 0}
    for _, row in ipairs(rows) do
      for i = 1, 5 do
        local w = ui.width_of(row[i])
        if w > widths[i] then widths[i] = w end
      end
    end
    local lines = {}
    for idx, row in ipairs(rows) do
      lines[#lines + 1] = table.concat({
        pad_right(row[1], widths[1]),
        pad_right(row[2], widths[2]),
        pad_right(row[3], widths[3]),
        pad_right(row[4], widths[4]),
        pad_left(row[5], widths[5]),
      }, "  ")
      if idx == 1 then
        local total_w = widths[1] + widths[2] + widths[3] + widths[4] + widths[5] + 8
        lines[#lines + 1] = ui.style(string.rep("─", total_w), {fg = "bright_black"})
      end
    end
    local badges = {}
    if #added > 0 then badges[#badges + 1] = ui.style("+" .. #added, {fg = "green", bold = true}) end
    if #updated > 0 then badges[#badges + 1] = ui.style("~" .. #updated, {fg = "yellow", bold = true}) end
    if #removed > 0 then badges[#badges + 1] = ui.style("-" .. #removed, {fg = "red", bold = true}) end
    print(ui.style("Package changes", {fg = "cyan", bold = true}) .. "  " .. table.concat(badges, " "))
    print(ui.style{text = table.concat(lines, "\n"), border = "rounded", border_fg = "cyan", padding_x = 1})
  end
  local function copy_if_present(name)
    if oslo.fs.exists("/etc/nixos/" .. name) then
      run({"cp", "-a", "--", "/etc/nixos/" .. name, repo .. "/" .. name})
    end
  end
  -- /etc/nixos holds only this machine's identity; the code is the staged repo.
  local update = oslo.env.get("NIXOS_INSTALL_ACTION") ~= "install" and oslo.fs.exists("/etc/nixos/user.nix")
  if not update then print("Installing a new machine.") end
  local role, device, info

  if update then
    if not oslo.fs.exists("/etc/nixos/user.nix") then
      die("No machine identity found in /etc/nixos. Choose Install from the live system.")
    end
    for _, name in ipairs({"user.nix", "machine.nix", "hardware.nix", "disko.nix", "local.nix"}) do copy_if_present(name) end
    if oslo.fs.exists(repo .. "/machine.nix") then
      local machine = oslo.json.decode(nix("eval", "--json", "--file", repo .. "/machine.nix"))
      role, device = machine.profile, machine.device
      if type(device) ~= "string" or not device:match("^[a-z0-9][a-z0-9_-]*$") then die("Invalid saved device name") end
      -- Device folders are named after hosts; identities saved under older names follow.
      local renamed = {fp6 = "fair", odin3 = "odin", t480 = "nova", xps = "core", logi = "benq",
        ["aetina-orinnx"] = "orin", ["ayn-odin3"] = "odin", ["beelink-memini"] = "nest", ["custom-z790"] = "tron",
        ["dell-xps15"] = "core", ["fairphone-fp6"] = "fair", ["lenovo-pgx"] = "lama", ["lenovo-t480"] = "nova",
        ["lenovo-tb321fu"] = "lego", ["microsoft-surfacepro5"] = "surf", ["minisforum-hm90"] = "hive",
        ["onlogic-k800"] = "benq", ["raspberrypi-pi5"] = "rasp", ["starfive-visionfive2lite"] = "risc"}
      if renamed[device] then
        device = renamed[device]
        write(repo .. "/machine.nix", "{ profile = " .. quoted(role) .. "; device = " .. quoted(device) .. "; }\n")
      end
      if not oslo.fs.exists(repo .. "/devices/" .. device .. "/device.json") then
        run({"cp", "-a", "--", "/etc/nixos/devices/" .. device, repo .. "/devices/" .. device})
      end
      info = oslo.json.decode(assert(oslo.fs.read(repo .. "/devices/" .. device .. "/device.json")))
      -- The repository decides a device's profile; a changed one is saved here too.
      if info.profile and info.profile ~= role then
        print("Profile changed in device.json: #" .. role .. " becomes #" .. info.profile .. ".")
        role = info.profile
        write(repo .. "/machine.nix", "{ profile = " .. quoted(role) .. "; device = " .. quoted(device) .. "; }\n")
      end
    else
      role = arg[2] or choose("Installed profile", roles)
      if not oslo.fs.exists(repo .. "/disko.nix") and not oslo.fs.exists(repo .. "/hardware.nix") then
        die("This installation needs a device selection or its existing hardware/disko.nix.")
      end
    end
    if not valid_role(role) then die("Unknown profile") end
    local label = "#" .. role .. (device and (" (" .. device .. ")") or "")
    local fp6 = info and info.install == "fp6"
    -- A failed update leaves the GPU awake; the next update or a reboot resets it.
    if fp6 then root({"bash", repo .. "/device-recipes/fairphone-fp6/software/gpu-awake.sh", "on"}) end
    refresh_inputs()
    local config = "path:" .. repo .. "#nixosConfigurations." .. role .. ".config"
    local platform = spin_capture("Evaluating " .. label .. "...", nix_argv("eval", "--raw", config .. ".nixpkgs.hostPlatform.system"))
    local expected = ({x86_64 = "x86_64-linux", aarch64 = "aarch64-linux"})[run_quiet({"uname", "-m"})]
    if platform ~= expected then die("Selected device architecture does not match this machine") end
    local prepare = spin_capture("Preparing dotfiles...", nix_argv("build", "--no-link", "--print-out-paths", config .. ".system.build.prepareDotfiles"))
    local boot
    if info and info.install == "fp6" then
      boot = spin_capture("Building FP6 boot image...", nix_argv("build", "--no-link", "--print-out-paths", config .. ".system.build.fp6BootImage"))
      root({"bash", repo .. "/device-recipes/fairphone-fp6/software/update-boot.sh", "--check", boot})
    end
    root({prepare})
    -- The shell is a user service a rebuild only reloads: one the rebuild
    -- changed (its unit, or the shell it runs) is restarted, so the new eva
    -- is the one on screen.
    local function shell_paths()
      local out = {}
      for _, path in ipairs({"/etc/systemd/user/eva.service", "/etc/systemd/user/morf.service"}) do
        local result = oslo.run{"readlink", "-f", path, capture_out = true}
        out[#out + 1] = result.ok and result.out or ""
      end
      return table.concat(out, "\n")
    end
    local query = nix_argv("eval", "--raw", config .. ".programs.eva", "--apply",
      "eva: if eva.enable then eva.user else \"\"")
    query.capture_out = true
    local eva = oslo.run(query)
    local user = eva.ok and eva.out or ""
    local function user_systemctl(...)
      local command = {"systemctl", "--user", "--machine=" .. user .. "@", ...}
      if run({"id", "-u"}, true) ~= "0" then table.insert(command, 1, "sudo") end
      return oslo.run(command).ok
    end
    -- Whether the shell is on screen before the switch, under either unit name:
    -- a switch stops the unit it renames, so the shell is started by its new name.
    local shell_running = user ~= "" and (user_systemctl("is-active", "--quiet", "eva.service")
      or user_systemctl("is-active", "--quiet", "morf.service"))
    local shell_before = shell_paths()
    local prev_system = oslo.fs.exists("/run/current-system")
      and run_quiet({"readlink", "-f", "/run/current-system"}):gsub("%s+$", "") or ""
    -- NIXOS_ACTION=test tries until reboot; boot builds and registers without switching yet.
    local env_action = os.getenv("NIXOS_ACTION")
    local action = (env_action == "test" or env_action == "boot") and env_action or "switch"
    if run_quiet({"id", "-u"}) ~= "0" then run({"sudo", "-v"}) end
    spin_run("Building and switching " .. label .. "...", root_argv({
      "nixos-rebuild", action, "--flake", "path:" .. repo .. "#" .. role,
      "--option", "accept-flake-config", "true"
    }))
    local next_system = oslo.fs.exists("/run/current-system")
      and run_quiet({"readlink", "-f", "/run/current-system"}):gsub("%s+$", "") or ""
    show_package_changes(prev_system, next_system)
    if shell_running and shell_paths() ~= shell_before then
      if user_systemctl("is-active", "--quiet", "morf.service") then user_systemctl("stop", "morf.service") end
      if user_systemctl("restart", "eva.service") then print("Restarted the shell for " .. user .. ".")
      else print("The shell changed; restart it with: systemctl --user restart eva.service") end
    end
    -- A test changes nothing that outlives a reboot: no boot image, no saved identity.
    if action == "test" then
      print(ui.style("✓", {fg = "green", bold = true}) .. " Testing " .. label .. " until the next reboot; nothing saved.")
      return
    end
    if boot then root({"bash", repo .. "/device-recipes/fairphone-fp6/software/update-boot.sh", boot}) end
    root({"bash", repo .. "/shared/installer/save-identity.sh", repo, "/etc/nixos", device or ""})
    if fp6 then root({"bash", repo .. "/device-recipes/fairphone-fp6/software/gpu-awake.sh", "auto"}) end
    print(ui.style("✓", {fg = "green", bold = true}) .. " Updated " .. label .. ".")
    return
  end

  if oslo.run{"sh", "-c", "test -r /proc/device-tree/compatible && tr '\\0' '\\n' < /proc/device-tree/compatible | grep -Fxq fairphone,fp6"}.ok then
    die("Use Update on the installed FP6. First installation uses the image/Fastboot steps in devices/fair/README.md.")
  end
  if oslo.run{"mountpoint", "-q", "/mnt"}.ok then die("Unmount /mnt before starting a new installation") end
  local catalog, choices = {}, {}
  for path in run({"find", repo .. "/devices", "-mindepth", "2", "-maxdepth", "2", "-name", "device.json", "-type", "f"}, true):gmatch("[^\n]+") do
    local name = path:match("/devices/([^/]+)/device.json$")
    local data = oslo.json.decode(assert(oslo.fs.read(path)))
    if name and name:match("^[a-z0-9][a-z0-9_-]*$") then
      local label = name .. " (" .. data.profile .. ")"
      catalog[label] = {name = name, data = data}
      table.insert(choices, label)
    end
  end
  table.sort(choices)
  table.insert(choices, "New device")
  local selected = arg[3] and "New device" or choose("Device", choices)
  local layout
  if selected ~= "New device" then
    device, info = catalog[selected].name, catalog[selected].data
    role = info.profile
    if arg[2] and arg[2] ~= role then die("That saved device uses #" .. role) end
    if info.install == "fp6" then
      print("The FP6 uses Android boot images and its existing bootloader, not the live-USB Disko path.")
      run({"cat", repo .. "/devices/fair/README.md"})
      print("On an already installed FP6, this installer updates the saved configuration automatically.")
      return
    end
    if info.install == "image" then
      print("This device installs from a prebuilt drive image, not the live-USB Disko path.")
      run({"cat", repo .. "/devices/" .. device .. "/README.md"})
      return
    end
    if info.install ~= "disko" then die("Unsupported installation method") end
    layout = repo .. "/devices/" .. device .. "/storage.nix"
    -- A portable device names no disk; the answer stays in this machine's local.nix.
    if info.disk == "ask" then
      local disks, labels = {}, {}
      for path in run({"lsblk", "-dnpro", "NAME,TYPE"}, true):gmatch("(%S+) disk") do
        if not run({"lsblk", "-nr", "-o", "MOUNTPOINT", path}, true):match("%S") then
          local label = run({"lsblk", "-dn", "-o", "PATH,SIZE,TRAN,MODEL", path}, true):gsub("%s+", " "):gsub("^ ", ""):gsub(" $", "")
          disks[label] = path
          table.insert(labels, label)
        end
      end
      if #labels == 0 then die("No unmounted disk was found") end
      local disk = disks[choose("Disk to erase", labels)]
      for link in run({"find", "/dev/disk/by-id", "-type", "l"}, true):gmatch("[^\n]+") do
        if oslo.run{"test", link, "-ef", disk}.ok then disk = link; break end
      end
      write(repo .. "/local.nix", "{ disko.devices.disk." .. device .. ".device = " .. quoted(disk) .. "; }\n")
    end
  else
    role = arg[2] or choose("Profile", roles)
    if not valid_role(role) then die("Choose laptop, workstation, builder, server, phone, handheld or iot") end
    device = input("Device name", nil, function(value)
      return value:match("^[a-z0-9][a-z0-9_-]*$") and not oslo.fs.exists(repo .. "/devices/" .. value),
        "Choose a new name using lowercase letters, digits, hyphens and underscores"
    end)
    local directory = repo .. "/devices/" .. device
    run({"mkdir", "-p", directory})
    local hardware_options = {"Use an existing hardware.nix"}
    if oslo.fs.exists("/sys/firmware/efi") then table.insert(hardware_options, "Detect this UEFI machine") end
    local generated = choose("Hardware configuration", hardware_options) == "Detect this UEFI machine"
    if generated then
      write(directory .. "/hardware.nix", root({"nixos-generate-config", "--show-hardware-config", "--no-filesystems"}, true))
    else
      print("Select a self-contained hardware module defining this device's kernel and bootloader.")
      local file = ui.file{start = oslo.sys.pwd()}
      if not file then die("Cancelled") end
      run({"cp", "--", file, directory .. "/hardware.nix"})
    end
    layout = arg[3]
    if not layout then
      if choose("Disko layout", {"Use an existing Disko file", "Create a Disko file"}) == "Create a Disko file" then
        layout = directory .. "/storage.nix"
        run({"bash", repo .. "/discio.sh", layout})
      else
        layout = ui.file{start = oslo.sys.pwd()}
        if not layout then die("Cancelled") end
      end
    end
    if not oslo.run{"test", "-f", layout}.ok then die("Disko file not found") end
    if layout ~= directory .. "/storage.nix" then run({"cp", "--", layout, directory .. "/storage.nix"}) end
    layout = directory .. "/storage.nix"
    local platform = ({x86_64 = "x86_64-linux", aarch64 = "aarch64-linux"})[run({"uname", "-m"}, true)]
    if not platform then die("Unsupported CPU architecture") end
    info = {name = device, profile = role, system = platform, install = "disko", boot = generated and "uefi" or "custom", loader = generated and "systemd-boot" or nil}
    write(directory .. "/device.json", oslo.json.encode(info) .. "\n")
    write(directory .. "/default.nix", "{ imports = [ ./hardware.nix ./storage.nix ]; }\n")
  end
  if info.boot == "uefi" and not oslo.fs.exists("/sys/firmware/efi") then die("Boot the live environment in UEFI mode for this device") end
  local platform = ({x86_64 = "x86_64-linux", aarch64 = "aarch64-linux"})[run({"uname", "-m"}, true)]
  if info.system ~= platform then die("Install from a live environment matching the saved device's architecture") end
  for _, tool in ipairs({"nixos-install", "nixos-enter", "lsblk", "mountpoint"}) do
    if not oslo.run{"sh", "-c", 'command -v "$1"', "installer", tool}.ok then die(tool .. " is required in the live environment") end
  end
  write(repo .. "/machine.nix", "{ profile = " .. quoted(role) .. "; device = " .. quoted(device) .. "; }\n")
  local username = input("Username", nil, function(value)
    return #value <= 32 and value:match("^[a-z_][a-z0-9_-]*$") and value ~= "root", "Choose a valid non-root username"
  end)
  write(repo .. "/user.nix", "{ bresilla.user.name = " .. quoted(username) .. "; }\n")
  refresh_inputs()
  local flake = "path:" .. repo .. "#nixosConfigurations." .. role .. ".config"
  local paths = nix("eval", "--raw", flake .. ".disko.devices.disk", "--apply",
    'disks: builtins.concatStringsSep "\n" (map (disk: disk.device) (builtins.attrValues disks))')
  local targets = {}
  for disk in paths:gmatch("[^\n]+") do
    if not disk:match("^/dev/") or not oslo.run{"test", "-b", disk}.ok then
      die(disk .. " is not a block device under /dev")
    end
    if run({"lsblk", "-dnro", "TYPE", disk}, true) ~= "disk" then die("Select a whole disk, not a partition: " .. disk) end
    if run({"lsblk", "-nr", "-o", "MOUNTPOINT", disk}, true):match("%S") then
      die(disk .. " has mounted partitions or active swap; unmount them first")
    end
    run({"lsblk", "-d", "-o", "NAME,SIZE,MODEL", disk})
    table.insert(targets, disk)
  end
  if #targets == 0 then die("Your Disko file must define at least one disk") end
  print("Validating #" .. role .. " and preparing Disko before disk erasure...")
  nix("eval", "--raw", flake .. ".system.build.toplevel.drvPath")
  local script = nix("build", "--no-link", "--print-out-paths", flake .. ".system.build.diskoScript")
  local prepare = nix("build", "--no-link", "--print-out-paths", flake .. ".system.build.prepareDotfiles")
  local swaps = nix("eval", "--raw", flake .. ".swapDevices", "--apply",
    'swaps: builtins.concatStringsSep "\n" (map (swap: swap.device) swaps)')
  local expected = table.concat(targets, " ")
  print("\nInstall #" .. role .. " for " .. username .. " using " .. layout)
  print("ALL DATA ON THESE DISKS WILL BE ERASED: " .. expected)
  -- Erasure needs three separate yes answers; any no cancels.
  for attempt = 1, 3 do
    if ui.confirm{question = "Erase these disks and install? (" .. attempt .. "/3)", default = false} ~= true then
      die("Cancelled; no disks were changed")
    end
  end
  -- Recheck immediately before erasure; a disk might have been mounted during the prompts.
  if oslo.run{"mountpoint", "-q", "/mnt"}.ok then die("Unmount /mnt before installing") end
  for _, disk in ipairs(targets) do
    if run({"lsblk", "-nr", "-o", "MOUNTPOINT", disk}, true):match("%S") then
      die(disk .. " has mounted partitions or active swap; unmount them first")
    end
  end
  root({script})
  -- Disko formats swap without enabling it in the live ISO. Use the selected
  -- layout's block devices while building; boot-only encrypted swap is skipped.
  local active_swaps = {}
  for device in run({"swapon", "--show=NAME", "--noheadings", "--raw"}, true):gmatch("[^\n]+") do
    active_swaps[run({"readlink", "-f", "--", device}, true)] = true
  end
  for device in swaps:gmatch("[^\n]+") do
    if oslo.run{"test", "-b", device}.ok then
      local path = run({"readlink", "-f", "--", device}, true)
      if not active_swaps[path] then
        print("Activating installation swap: " .. device)
        root({"swapon", "--", device})
        active_swaps[path] = true
      end
    end
  end
  root({"bash", repo .. "/shared/installer/save-identity.sh", repo, "/mnt/etc/nixos", device})
  root({"nixos-install", "--root", "/mnt", "--flake", "path:" .. repo .. "#" .. role,
    "--option", "accept-flake-config", "true",
    "--option", "extra-substituters", caches.bresilla.url,
    "--option", "extra-trusted-public-keys", caches.bresilla.key})
  root({prepare, "/mnt"})
  print("Set the password for " .. username .. ":")
  root({"nixos-enter", "--root", "/mnt", "--", "passwd", username})
  print("Installed #" .. role .. ". Identity: /etc/nixos. Reboot when ready.")
end
local ok, message = pcall(main)
if not ok then
  io.stderr:write("error: " .. tostring(message) .. "\n")
  os.exit(1)
end
