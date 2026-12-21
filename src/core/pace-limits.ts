// Minutes. The day envelope includes local transfers, but meals and slack are protected.
export const paceLimits = {
  relaxed: {visit:270, usable:360, lunch:90, margin:60, end:1080},
  balanced:{visit:360, usable:480, lunch:60, margin:60, end:1140},
  packed:  {visit:465, usable:600, lunch:60, margin:30, end:1260},
};

