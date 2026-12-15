-- x-api-key per request, round-robin over /bench/tokens/apikeys.txt (keyId.secret).
package.path = "/scripts/?.lua;" .. package.path
local common = require("common")
local keys, i

function init(args)
  common.seed()
  keys = common.lines("/bench/tokens/apikeys.txt")
  i = math.random(#keys)
end

function request()
  i = i % #keys + 1
  return wrk.format("GET", nil, { ["x-api-key"] = keys[i] })
end
