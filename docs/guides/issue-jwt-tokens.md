# Issuing tokens the `jwt` plugin accepts

How to write a token issuer (an auth service of your own) whose tokens pass the gateway's
[`jwt`](../plugins/jwt.md) plugin. It starts from a review of a typical jjwt + HS256 `JwtService`,
then gives the recommended RS256 + JWKS version.

Reference: [plugin page](../plugins/jwt.md), [ADR 0015](../adr/0015-authentication-and-ssrf.md),
[`JwtVerifier`](../../gateway-plugins/src/main/java/apigw/plugins/jwt/JwtVerifier.java),
[`JwtPluginFactory`](../../gateway-plugins/src/main/java/apigw/plugins/jwt/JwtPluginFactory.java),
[`JwtPlugin`](../../gateway-plugins/src/main/java/apigw/plugins/jwt/JwtPlugin.java),
[`Jwks`](../../gateway-plugins/src/main/java/apigw/plugins/jwt/Jwks.java),
[`OidcKeySources`](../../gateway-plugins/src/main/java/apigw/plugins/jwt/OidcKeySources.java).

The code samples assume Spring and jjwt 0.12.x. They have not been compiled or run here.

## 1. Review of a typical HS256 issuer

The service under review:

```java
public class JwtService {

    private final JwtConfig jwtConfig;
    private SecretKey signingKey;

    @PostConstruct
    void init() {
        this.signingKey = Keys.hmacShaKeyFor(Base64.getDecoder().decode(jwtConfig.secret()));
    }

    public String generateToken(Long userId, String sessionId, Integer roleId) {
        var now = new Date();
        var expiry = new Date(now.getTime() + jwtConfig.expirySeconds() * 1000);
        return Jwts.builder()
                .subject(String.valueOf(userId))
                .claims(Map.of("sid", sessionId, "uid", userId, "roleId", roleId))
                .issuedAt(now)
                .expiration(expiry)
                .signWith(signingKey)
                .compact();
    }

    public String generateSessionId() {
        return UUID.randomUUID().toString().replace("-", "");
    }

    /** Returns null if token is invalid/expired. */
    public Jws<Claims> validateToken(String token) {
        return Jwts.parser().verifyWith(signingKey).build().parseSignedClaims(token);
    }

    // extractUserId / extractSessionId / extractRoleId: claims.get(...) with a null check
}
```

### Blockers: the gateway rejects every token this code produces

1. **There is no `iss` claim.** The gateway picks the issuer by `iss` before it checks anything else
   (`JwtVerifier`), so these tokens fail with `UNKNOWN_ISSUER`. Add `.issuer(...)` with the exact value
   configured in `issuers[].issuer`.
2. **There is no `aud` claim.** `aud` must match one of the configured `audiences`. Add
   `.audience().add("orders-api").and()`.
3. **The algorithm is chosen implicitly.** `signWith(key)` lets jjwt choose the algorithm from the key
   length: 32–47 bytes gives HS256, 48–63 gives HS384, 64 or more gives HS512. The gateway accepts only
   the pinned algorithms, so a longer secret quietly changes `alg` and every token fails. Use
   `signWith(key, Jwts.SIG.HS256)`. The gateway also requires the secret to be at least as long as the
   largest pinned algorithm needs.
4. **The two sides read the secret differently.** The service base64-decodes its configured secret. The
   gateway reads `secretFile` as **raw bytes** and strips trailing `\n`/`\r` bytes (`JwtPluginFactory`).
   That causes two problems:
   - If someone copies the base64 text into `secretFile`, the two sides use different keys and every
     signature fails.
   - If the decoded random secret happens to end in `0x0A` or `0x0D`, the gateway cuts those bytes off
     and the signature fails. About 1 in 128 random secrets ends this way.

   **Fix:** give both sides the same file of raw bytes. Generate it so it can't end in CR/LF, for example
   `openssl rand -hex 32 | tr -d '\n' > secret` (64 ASCII bytes), and have the service read those bytes
   as they are instead of base64-decoding them.

### Functional gaps

5. **`roleId` (an Integer) never becomes a role.** `rolesClaim` only collects text: an array of strings or
   a space-separated string (`JwtPlugin`). A number is silently ignored, so `authz` sees no roles. Emit
   something like `"roles": ["admin"]` and set `rolesClaim: "roles"`.
6. **There is no `jti`, so a token can't be revoked.** The gateway checks `jti` against
   `policies/revoked-tokens`. Without it, logging out or killing a session can't block a token that is
   still valid. Add a random `.id(...)` to each token. Keep `sid` for the session, and revoke a session by
   revoking the `jti` values issued for it.
7. **There is no tenant claim.** If any route is tenant-scoped, add something like `tid` and set
   `tenantClaim`.

### Design recommendation

8. **Prefer RS256 with a JWKS endpoint over HS256.** With HS256, every gateway node holds the signing
   secret and can mint tokens, so a compromised node or a leaked file lets an attacker forge any identity.
   `secretFile` also holds only one key, so rotating it means every live token fails at once. With RS256,
   the service publishes a JWKS and adds a `kid` to each token, and the gateway uses `jwksUri`, refreshes
   keys on its own and fetches early on an unknown `kid`, so rotation needs no downtime. ADR 0015 measured
   RS256 verification at 39 µs on first sight, against 360 µs for ES256, so RS256 is the better choice for
   the event loop. See [section 2](#2-recommended-rs256--jwks).

### Code-level issues

9. **`validateToken` doesn't do what its Javadoc says.** It says it returns `null` on an invalid token,
   but `parseSignedClaims` throws `JwtException`, so the `claims == null` checks never run. It also
   doesn't require `iss`, `aud` or `exp`, so it accepts tokens the gateway would reject. Add
   `.requireIssuer(...)`, `.requireAudience(...)` and `.clockSkewSeconds(60)`, and either fix the Javadoc
   or catch the exception. If requests always come through the gateway, decide which side owns
   validation instead of keeping two rule sets.
10. **`expirySeconds() * 1000` can overflow.** If `expirySeconds()` returns an `int`, it overflows above
    about 24.8 days. Use `Instant` arithmetic.
11. **`Map.of(...)` throws an NPE** if `sessionId` or `roleId` is null.
12. **`uid` repeats `sub`.** The gateway's principal ID comes from `sub`.
13. **`generateSessionId()` is fine.** `UUID.randomUUID()` uses `SecureRandom` and gives 122 bits of
    randomness.

### Fixed HS256 shape

Use this if you stay on HS256:

```java
public String generateToken(long userId, String sessionId, List<String> roles, String tenantId) {
    Instant now = Instant.now();
    return Jwts.builder()
            .issuer(jwtConfig.issuer())
            .audience().add(jwtConfig.audience()).and()
            .subject(Long.toString(userId))
            .id(generateSessionId())                       // per-token jti for revocation
            .claim("sid", Objects.requireNonNull(sessionId))
            .claim("roles", List.copyOf(roles))
            .claim("tid", tenantId)
            .issuedAt(Date.from(now))
            .expiration(Date.from(now.plusSeconds(jwtConfig.expirySeconds())))
            .signWith(signingKey, Jwts.SIG.HS256)
            .compact();
}
```

```json
{ "issuer": "https://auth.example.com", "audiences": ["orders-api"], "algorithms": ["HS256"],
  "secretFile": "/run/secrets/jwt-hs256", "rolesClaim": "roles", "tenantClaim": "tid", "maxAgeSeconds": 86400 }
```

`secretFile` must be an absolute path on the gateway hosts.

## 2. Recommended: RS256 + JWKS

**What the gateway requires of the JWKS endpoint and its keys** (`OidcKeySources`, `Jwks`):

- It fetches only over HTTPS and needs an **HTTP 200**. It doesn't follow redirects, so a 301
  (http→https, trailing slash) or 302 counts as a failed fetch.
- The response can be at most 1 MiB.
- Each key must be RSA with at least 2048 bits, have no `d`, and not have `use: "enc"`. If a key has
  `alg`, it must match the alg the token uses.
- Tokens need a `kid` once the set holds more than one key. Otherwise the gateway accepts a token only if
  exactly one key fits it.

### Keys

Generate one key pair per rotation, in PKCS#8 format (`openssl genpkey` writes that by default):

```bash
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out jwt-2026-12.key.pem
openssl pkey -in jwt-2026-12.key.pem -pubout -out jwt-2026-12.pub.pem
chmod 600 jwt-2026-12.key.pem   # mount as a secret; never in config or the image
```

The ADR's RS256 numbers were measured with 2048-bit keys. A 3072-bit key makes every verification on the
gateway slower; this has not been benchmarked.

### Config

```java
@ConfigurationProperties("jwt")
public record JwtConfig(
        String issuer,                     // exact value of the gateway's issuers[].issuer
        String audience,
        long expirySeconds,
        Path signingKeyFile,               // active private key (PKCS#8 PEM)
        List<Path> publishedPublicKeyFiles // next/previous public keys (SPKI PEM), published but not used to sign
) {
    public JwtConfig {
        publishedPublicKeyFiles = publishedPublicKeyFiles == null ? List.of() : List.copyOf(publishedPublicKeyFiles);
    }
}
```

### Key set

This class uses only JDK crypto. The `kid` is the RFC 7638 thumbprint, so it is the same on every
instance and needs no coordination between them.

```java
@Component
public final class JwtKeys {

    private static final Base64.Encoder B64 = Base64.getUrlEncoder().withoutPadding();
    private static final int MIN_RSA_BITS = 2048;

    private final PrivateKey signingKey;
    private final String signingKid;
    private final Map<String, RSAPublicKey> byKid;
    private final String jwksJson;

    public JwtKeys(JwtConfig cfg) throws IOException, GeneralSecurityException {
        KeyFactory rsa = KeyFactory.getInstance("RSA");
        var priv = (RSAPrivateCrtKey) rsa.generatePrivate(
                new PKCS8EncodedKeySpec(pem(cfg.signingKeyFile(), "PRIVATE KEY")));
        var signingPub = (RSAPublicKey) rsa.generatePublic(
                new RSAPublicKeySpec(priv.getModulus(), priv.getPublicExponent()));

        var keys = new LinkedHashMap<String, RSAPublicKey>();
        add(keys, signingPub);
        for (Path p : cfg.publishedPublicKeyFiles()) {
            add(keys, (RSAPublicKey) rsa.generatePublic(new X509EncodedKeySpec(pem(p, "PUBLIC KEY"))));
        }

        this.signingKey = priv;
        this.signingKid = thumbprint(signingPub);
        this.byKid = Map.copyOf(keys);
        this.jwksJson = keys.entrySet().stream()
                .map(e -> """
                        {"kty":"RSA","use":"sig","alg":"RS256","kid":"%s","n":"%s","e":"%s"}"""
                        .formatted(e.getKey(), b64(e.getValue().getModulus()), b64(e.getValue().getPublicExponent())))
                .collect(Collectors.joining(",", "{\"keys\":[", "]}"));
    }

    PrivateKey signingKey()                 { return signingKey; }
    String signingKid()                     { return signingKid; }
    RSAPublicKey verificationKey(String kid) { return byKid.get(kid); }
    String jwksJson()                       { return jwksJson; }

    private static void add(Map<String, RSAPublicKey> keys, RSAPublicKey k) throws NoSuchAlgorithmException {
        if (k.getModulus().bitLength() < MIN_RSA_BITS) {
            throw new IllegalStateException("RSA key below " + MIN_RSA_BITS + " bits; the gateway would refuse it");
        }
        keys.putIfAbsent(thumbprint(k), k);
    }

    /** RFC 7638: SHA-256 over the required members in lexicographic order. */
    private static String thumbprint(RSAPublicKey k) throws NoSuchAlgorithmException {
        String canonical = "{\"e\":\"" + b64(k.getPublicExponent()) + "\",\"kty\":\"RSA\",\"n\":\"" + b64(k.getModulus()) + "\"}";
        return B64.encodeToString(MessageDigest.getInstance("SHA-256").digest(canonical.getBytes(StandardCharsets.US_ASCII)));
    }

    /** Unsigned big-endian base64url (JWA §6.3.1): drop BigInteger's sign byte. */
    private static String b64(BigInteger v) {
        byte[] b = v.toByteArray();
        if (b.length > 1 && b[0] == 0) {
            b = Arrays.copyOfRange(b, 1, b.length);
        }
        return B64.encodeToString(b);
    }

    private static byte[] pem(Path file, String type) throws IOException {
        String s = Files.readString(file, StandardCharsets.US_ASCII);
        String begin = "-----BEGIN " + type + "-----", end = "-----END " + type + "-----";
        int i = s.indexOf(begin), j = s.indexOf(end);
        if (i < 0 || j < i) {
            // Don't echo file content. "RSA PRIVATE KEY" (PKCS#1) lands here: convert with `openssl pkcs8 -topk8 -nocrypt`.
            throw new IllegalArgumentException(file + ": expected a '" + type + "' PEM block");
        }
        return Base64.getMimeDecoder().decode(s.substring(i + begin.length(), j));
    }
}
```

### Service

```java
@Service
public class JwtService {

    private final JwtConfig cfg;
    private final JwtKeys keys;
    private final JwtParser parser;
    private final SecureRandom random = new SecureRandom();

    public JwtService(JwtConfig cfg, JwtKeys keys) {
        this.cfg = cfg;
        this.keys = keys;
        this.parser = Jwts.parser()
                .keyLocator(new LocatorAdapter<Key>() {
                    @Override
                    protected Key locate(JwsHeader h) {
                        // Pin the alg and resolve the key only by kid, as the gateway does.
                        if (!"RS256".equals(h.getAlgorithm()) || h.getKeyId() == null) {
                            throw new UnsupportedJwtException("unexpected alg or missing kid");
                        }
                        Key k = keys.verificationKey(h.getKeyId());
                        if (k == null) {
                            throw new UnsupportedJwtException("unknown kid");
                        }
                        return k;
                    }
                })
                .requireIssuer(cfg.issuer())
                .requireAudience(cfg.audience())
                .clockSkewSeconds(60)
                .build();
    }

    public String generateToken(long userId, String sessionId, List<String> roles, String tenantId) {
        Instant now = Instant.now();
        return Jwts.builder()
                .header().keyId(keys.signingKid()).and()
                .issuer(cfg.issuer())
                .audience().add(cfg.audience()).and()
                .subject(Long.toString(userId))
                .id(randomId())                                    // jti: per token, revocable at the gateway
                .claim("sid", Objects.requireNonNull(sessionId, "sessionId"))
                .claim("roles", List.copyOf(roles))                // strings, so the gateway's rolesClaim picks them up
                .claim("tid", tenantId)                            // null → claim omitted
                .issuedAt(Date.from(now))
                .expiration(Date.from(now.plusSeconds(cfg.expirySeconds())))
                .signWith(keys.signingKey(), Jwts.SIG.RS256)
                .compact();
    }

    /** @throws JwtException if the token is invalid, expired, or lacks exp */
    public Claims validateToken(String token) {
        Claims claims = parser.parseSignedClaims(token).getPayload();
        if (claims.getExpiration() == null) {             // jjwt doesn't require exp; the gateway does
            throw new MalformedJwtException("missing exp");
        }
        return claims;
    }

    public String generateSessionId() {
        return randomId();
    }

    private String randomId() {
        byte[] b = new byte[16];
        random.nextBytes(b);
        return HexFormat.of().formatHex(b);
    }
}
```

### JWKS endpoint

```java
@RestController
class JwksController {

    private final JwtKeys keys;

    JwksController(JwtKeys keys) { this.keys = keys; }

    @GetMapping(value = "/.well-known/jwks.json", produces = MediaType.APPLICATION_JSON_VALUE)
    ResponseEntity<String> jwks() {
        return ResponseEntity.ok()
                .cacheControl(CacheControl.maxAge(Duration.ofMinutes(5)).cachePublic())
                .body(keys.jwksJson());
    }
}
```

Leave this path open (no auth) and make sure nothing redirects it: no http→https or trailing-slash
redirect in front of it.

### Gateway config

```json
{
  "name": "jwt",
  "config": {
    "issuers": [
      {
        "issuer": "https://auth.example.com",
        "audiences": ["orders-api"],
        "algorithms": ["RS256"],
        "jwksUri": "https://auth.example.com/.well-known/jwks.json",
        "caFile": "/etc/gw/auth-ca.pem",
        "refreshSeconds": 300,
        "minRefreshSeconds": 30,
        "rolesClaim": "roles",
        "tenantClaim": "tid"
      }
    ]
  }
}
```

- Leave out `caFile` if the endpoint's certificate is signed by a public CA.
- If the auth service also serves `/.well-known/openid-configuration` with a `jwks_uri`, you can use
  `"discovery": true` instead of `jwksUri`.
- The JWKS URL is not checked against `upstreamAllowCidrs`.

### Key rotation with no downtime

| Step | Service config | Wait before the next step |
|---|---|---|
| 1. Pre-publish | signing key `k1`; published keys `[k2.pub]` | at least `refreshSeconds` plus jitter (about 5–6 min) so every gateway has `k2` |
| 2. Switch | signing key `k2`; published keys `[k1.pub]` | token `expirySeconds` + 60 s, so every `k1` token has expired |
| 3. Retire | signing key `k2`; published keys `[]` | – |

Step 1's wait isn't strictly needed: the gateway re-fetches when it sees an unknown `kid`. But early
refreshes are limited to one per `minRefreshSeconds`, and requests wait (`PENDING`) while the refresh
runs. Publishing the key first avoids both.

During the step 2 rollout, some service instances sign with `k1` and some with `k2`. That's fine because
both keys are published.

### What changed from HS256

- The gateway holds only public keys, so a compromised gateway node can no longer mint tokens.
- Each token's `kid` is checked against the published set, and the published set gives rotation without
  an outage.
- No secret file is shared between the service and the gateways, which also removes the trailing CR/LF
  problem.
- Local validation pins RS256 and requires `kid`, `iss`, `aud` and `exp`, so it accepts the same tokens
  the gateway does.
