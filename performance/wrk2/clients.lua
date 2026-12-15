-- x-client header spread over 10,000 values: rate-limit keys (local and global).
package.path = "/scripts/?.lua;" .. package.path
local common = require("common")
local clients = {}

function init(args)
  common.seed()
  for k = 1, 10000 do clients[k] = "client-" .. k end
end

function request()
  return wrk.format("GET", nil, { ["x-client"] = clients[math.random(10000)] })
end
