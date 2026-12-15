-- Shared helpers for the wrk2 scripts in performance/wrk2 (mounted at /scripts, fixtures at /bench).
-- Each wrk2 thread has its own Lua state: init() runs per thread, request() per request.
local M = {}

function M.lines(path)
  local t = {}
  local f = assert(io.open(path, "r"), "cannot open " .. path)
  for line in f:lines() do
    if #line > 0 then t[#t + 1] = line end
  end
  f:close()
  assert(#t > 0, path .. " is empty")
  return t
end

-- Per-thread seed so threads do not send identical sequences.
local seeded = false
function M.seed()
  if not seeded then
    math.randomseed(os.time() + tonumber(tostring({}):match("0x(%x+)"), 16) % 100000)
    seeded = true
  end
end

return M
