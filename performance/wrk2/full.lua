-- Full pipeline: RS256 bearer token (round-robin pool), x-client for the rate-limit key, CORS Origin,
-- path under /api (rewritten to /v1 by request-transform).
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
  return wrk.format("GET", "/api/orders/" .. math.random(100000), {
    ["authorization"] = auth[i],
    ["x-client"] = "client-" .. math.random(10000),
    ["origin"] = "https://app.bench.example",
  })
end
