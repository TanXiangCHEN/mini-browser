package app.minibrowser.stage0;

public interface MediaExecutor {
    interface ProgressListener { void onProgress(int percent, String message); }
    /** Implementations run on the service's single worker thread. */
    void execute(MergeRequest request, CancellationToken cancellation, ProgressListener listener) throws Exception;
}
