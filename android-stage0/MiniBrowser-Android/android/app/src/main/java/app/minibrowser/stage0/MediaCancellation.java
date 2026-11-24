package app.minibrowser.stage0;

import java.util.concurrent.atomic.AtomicBoolean;

public final class MediaCancellation implements CancellationToken {
    public interface Callback { void cancel() throws Exception; }
    private final AtomicBoolean cancelled = new AtomicBoolean();
    private volatile Callback callback;

    public void setCallback(Callback callback) throws Exception {
        this.callback = callback;
        if (isCancelled() && callback != null) callback.cancel();
    }
    public void cancel() {
        if (!cancelled.compareAndSet(false, true)) return;
        Callback current = callback;
        if (current != null) try { current.cancel(); } catch (Exception ignored) {}
    }
    @Override public boolean isCancelled() { return cancelled.get(); }
}
