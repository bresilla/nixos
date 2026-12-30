# nest's shares, each a btrfs subvolume @<name> at /data/<name>, exported to hive.
# uid: its owner inside hive's container (hive shifts container uids by idBase, and NFS
# keeps numeric owners); none is root's. split: the config/ (root's, encrypted copies)
# and data/ layout. backup: snapshotted hourly and pushed by dump.
{
  idBase = 524288;
  shares = {
    veco = { uid = 3000; split = true; backup = true; };
    bank = { uid = 3001; split = true; backup = true; };
    bank-chunks = { uid = 3001; split = false; backup = false; };
    gate = { split = true; backup = true; };
    silo = { uid = 3002; split = true; backup = true; };
    desk = { uid = 3003; split = true; backup = true; };
    cast = { split = true; backup = true; };
    warp = { split = true; backup = true; };
  };
}
