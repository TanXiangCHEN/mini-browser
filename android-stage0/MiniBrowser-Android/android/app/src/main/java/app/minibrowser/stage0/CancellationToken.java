package app.minibrowser.stage0;

public interface CancellationToken {
    boolean isCancelled();
    default void throwIfCancelled() throws InterruptedException {
        if (isCancelled()) throw new InterruptedException("媒体任务已取消");
    }
}
