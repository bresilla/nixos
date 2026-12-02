{
  publicKey = "896Ixz1b/zfbokGfM7rM+uFPVBt+/Wte7Oz92xqPLAI=";
  endpoint = "ddns.bresilla.net:51821";
  address = "10.77.0.1";
  innernet = {
    interface = "skynet0";
    address = "10.20.1.1";
    builders = "10.20.3.0/24";
  };
  # Systems CI builds; a builder emulates the ones it is not.
  systems = [ "x86_64-linux" "aarch64-linux" "riscv64-linux" ];
  ciKey = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIHj9/OLKKJTwBvtYYTUKPzJ3LP77AGUaYctJSJbt69Y3 ci-ci-builder";
}
