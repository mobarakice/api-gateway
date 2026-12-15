-- Bearer token per request, round-robin over a pool file (default the RS256 pool).
--   wrk2 ... -s /scripts/tokens.lua http://gw:8080/hello -- /bench/tokens/rs256.txt
package.path = "/scripts/?.lua;" .. package.path
local common = require("common")
local auth, i

function init(args)
  common.seed()
  local tokens = common.lines(args[1] or "/bench/tokens/rs256.txt")
  auth = {}
  for k, t in ipairs(tokens) do auth[k] = "Bearer " .. t end
  i = math.random(#auth)
end

function request()
  i = i % #auth + 1
  return wrk.format("GET", nil, { ["authorization"] = auth[i] })
end
