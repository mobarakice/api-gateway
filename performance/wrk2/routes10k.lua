-- Random lookups over the routes10k fixture (same shapes as RouterBenchmark): exact, template and prefix
-- routes behind api.example.com, *.tenant.example or no host, plus misses (404).
package.path = "/scripts/?.lua;" .. package.path
local common = require("common")
local SERVICES = 3334

function init(args)
  common.seed()
end

function request()
  local i = math.random(0, SERVICES - 1)
  local host
  local m = i % 3
  if m == 0 then host = "other.org" elseif m == 1 then host = "api.example.com" else host = "acme.tenant.example" end
  local kind = math.random(4)
  local path
  if kind == 1 then
    path = "/svc" .. i .. "/health"
  elseif kind == 2 then
    path = "/svc" .. i .. "/v1/items/" .. math.random(1000000)
  elseif kind == 3 then
    path = "/svc" .. i .. "/files/a/b/c.txt"
  else
    path = "/svc" .. i .. "/missing/path"
  end
  -- "Host" must be capitalised: wrk.format adds its own Host header unless this exact key is set,
  -- and the gateway rejects a request with two Host headers (400).
  return wrk.format("GET", path, { ["Host"] = host })
end
