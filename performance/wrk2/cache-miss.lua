-- Unique query per request so every lookup misses the response cache (then stores, evicting older entries).
package.path = "/scripts/?.lua;" .. package.path
local common = require("common")
local prefix, n

function init(args)
  common.seed()
  prefix = "/cacheable/item?t=" .. math.random(1000000000) .. "&n="
  n = 0
end

function request()
  n = n + 1
  return wrk.format("GET", prefix .. n)
end
