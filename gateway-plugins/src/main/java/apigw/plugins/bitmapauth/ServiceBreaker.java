package apigw.plugins.bitmapauth;

/**
 * Closed / open / half-open breaker for the permission service (ADR 0030). Shared by every event loop, so
 * each method is a short monitor-guarded section with no I/O inside it.
 *
 * <p>Closed: the last {@code window} results are kept in a ring; once at least {@code minCalls} are in it and
 * the failure share reaches {@code failureRatePercent}, the breaker opens. Open: every call is refused until
 * {@code openMs} has passed. Half-open: up to {@code halfOpenCalls} trial calls go through; one failure
 * re-opens, {@code halfOpenCalls} successes close and clear the window.
 *
 * <p>{@link #tryAcquire} returns a permit kind and the caller reports the result with it, so a call admitted
 * while closed never counts as a half-open trial after the state changed.
 */
public final class ServiceBreaker {

    public static final int REJECTED = 0;
    public static final int CLOSED_PERMIT = 1;
    public static final int TRIAL_PERMIT = 2;

    /** Breaker thresholds. */
    public record Settings(int window, int minCalls, int failureRatePercent, long openMs, int halfOpenCalls) {

        public static final Settings DEFAULT = new Settings(50, 10, 50, 10_000, 3);

        public Settings {
            if (window < 1 || minCalls < 1 || minCalls > window || failureRatePercent < 1
                    || failureRatePercent > 100 || openMs < 1 || halfOpenCalls < 1) {
                throw new IllegalArgumentException("invalid breaker settings");
            }
        }
    }

    enum State { CLOSED, OPEN, HALF_OPEN }

    private final Settings settings;
    private final boolean[] ring;
    private int next;
    private int size;
    private int failures;
    private State state = State.CLOSED;
    private long openUntilMs;
    private int trialsInFlight;
    private int trialsSucceeded;
    private long opened;

    public ServiceBreaker(Settings settings) {
        this.settings = settings;
        this.ring = new boolean[settings.window()];
    }

    public synchronized int tryAcquire(long nowMs) {
        if (state == State.CLOSED) {
            return CLOSED_PERMIT;
        }
        if (state == State.OPEN) {
            if (nowMs < openUntilMs) {
                return REJECTED;
            }
            state = State.HALF_OPEN;
            trialsInFlight = 0;
            trialsSucceeded = 0;
        }
        if (trialsInFlight + trialsSucceeded < settings.halfOpenCalls()) {
            trialsInFlight++;
            return TRIAL_PERMIT;
        }
        return REJECTED;
    }

    public synchronized void onResult(int permit, boolean failure, long nowMs) {
        if (permit == TRIAL_PERMIT) {
            if (state != State.HALF_OPEN) {
                return;
            }
            trialsInFlight--;
            if (failure) {
                open(nowMs);
            } else if (++trialsSucceeded >= settings.halfOpenCalls()) {
                state = State.CLOSED;
                clear();
            }
            return;
        }
        if (permit != CLOSED_PERMIT || state != State.CLOSED) {
            return;
        }
        if (size == ring.length) {
            if (ring[next]) {
                failures--;
            }
        } else {
            size++;
        }
        ring[next] = failure;
        if (failure) {
            failures++;
        }
        next = (next + 1) % ring.length;
        if (size >= settings.minCalls() && failures * 100L >= (long) settings.failureRatePercent() * size) {
            open(nowMs);
        }
    }

    /** True while open or half-open (metrics). */
    public synchronized boolean isOpen() {
        return state != State.CLOSED;
    }

    synchronized State state() {
        return state;
    }

    /** How many times the breaker opened since start (metrics). */
    public synchronized long timesOpened() {
        return opened;
    }

    private void open(long nowMs) {
        state = State.OPEN;
        openUntilMs = nowMs + settings.openMs();
        trialsInFlight = 0;
        trialsSucceeded = 0;
        opened++;
        clear();
    }

    private void clear() {
        java.util.Arrays.fill(ring, false);
        next = 0;
        size = 0;
        failures = 0;
    }
}
