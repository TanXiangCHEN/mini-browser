package app.minibrowser.stage0;

import android.content.SharedPreferences;
import android.os.Bundle;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.webkit.WebView;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    // 0.1.17：悬浮唤回按钮位置持久化，避免升级后回到遮挡页面控件的位置。
    private static final String PREF_RECALL = "mb_recall_button";
    private static final String KEY_RECALL_X_DP = "x_dp";
    private static final String KEY_RECALL_Y_DP = "y_dp";

    private BrowserController browserController;
    // 0.1.11 两态布局引用。
    private View trustedUiRef;
    private FrameLayout contentRef;
    private View recallRef;
    private View stackRef;
    private View statusSpacerRef;
    private boolean uiOverlay = false; // 网页态下前端 UI 是否临时覆盖显示
    // 拖动状态：只有移动超过阈值才保存位置，否则仍当作点击唤回 UI。
    private float recallDownX;
    private float recallDownY;
    private float recallStartLeft;
    private float recallStartTop;
    private boolean recallDragging;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        CrashGuard.install(this);
        registerPlugin(MiniBrowserPlugin.class);
        super.onCreate(savedInstanceState);
    }

    /**
     * 0.1.11 布局重构（三处真机诉求统一解决）：
     *  1) 顶部时间与电量栏重合 → 根布局顶部加 statusBar 高度垫片，整屏下移；
     *  2) 开屏下方白屏 → 起始页前端 UI 铺满、content 容器 GONE；
     *  3) 打开网页进入全屏 → 网页态前端 UI GONE、内容 WebView 铺满，
     *     右上角悬浮「≡」按钮可唤回 UI 覆盖层操作地址栏 / 标签。
     *
     * 仍保持 0.1.6 时序：本方法在 MiniBrowserPlugin.load()（Bridge 构造期、
     * loadWebView 之前）同步调用，trustedUi 已创建、尚未 loadUrl。
     */
    BrowserController installBrowser(WebView trustedUi, BrowserController.EventListener listener) {
        if (browserController != null) return browserController;
        if (trustedUi == null) return null;

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(0xff0b0e13);

        // (1) 状态栏避让垫片：从 decorView insets 读高度，兼容刘海屏 / 手势导航。
        View spacer = new View(this);
        statusSpacerRef = spacer;
        int statusH = statusBarHeight();
        root.addView(spacer, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, statusH));

        // 叠加层：内容 WebView 在下，前端 UI 在上，悬浮按钮最上。
        FrameLayout stack = new FrameLayout(this);
        root.addView(stack, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        FrameLayout content = new FrameLayout(this);
        contentRef = content;
        stack.addView(content, new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        content.setVisibility(View.GONE); // 起始页：先隐藏，消除下方白屏

        if (trustedUi.getParent() instanceof ViewGroup) ((ViewGroup) trustedUi.getParent()).removeView(trustedUi);
        trustedUiRef = trustedUi;
        stack.addView(trustedUi, new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        stackRef = stack;
        // 悬浮唤回按钮：网页全屏态显示，点击在「全屏」与「UI 覆盖」间切换。
        // 0.1.17：缩小到 30dp 方形，默认向右上角内缩，避免压住页面自身的关闭按钮；
        //          按住拖动可换位置，坐标按 dp 持久化到 SharedPreferences。
        TextView recall = new TextView(this);
        recallRef = recall;
        recall.setText("≡");
        recall.setTextSize(14);
        recall.setGravity(Gravity.CENTER);
        recall.setTextColor(0xffffffff);
        recall.setBackgroundColor(0xe60f172a);
        recall.setPadding(0, 0, 0, 0);
        recall.setContentDescription("唤回浏览器界面，可拖动");
        int recallPx = dp(30);
        FrameLayout.LayoutParams rp = new FrameLayout.LayoutParams(recallPx, recallPx,
            Gravity.TOP | Gravity.END);
        rp.topMargin = dp(8);
        rp.rightMargin = dp(8);
        stack.addView(recall, rp);
        recall.setVisibility(View.GONE);
        recall.setOnTouchListener(this::onRecallTouch);
        stack.post(() -> applyRecallPosition());

        setContentView(root);
        root.post(() -> applyInsets(spacer));

        browserController = new BrowserController(this, content, listener);
        browserController.setContentModeListener(this::setContentMode);
        browserController.attach();
        // 冷启动 attach()→loadActive() 会短暂触发 webVisible=true；强制回到起始页态，
        // 之后由前端 syncStage() 的 activate(null/ tabId) 正确驱动。
        setContentMode(false);
        return browserController;
    }

    /** 悬浮按钮：网页全屏 ↔ UI 覆盖层切换（地址栏 / 标签栏临时显示）。 */
    private void toggleUiOverlay() {
        if (trustedUiRef == null || contentRef == null) return;
        uiOverlay = !uiOverlay;
        trustedUiRef.setVisibility(uiOverlay ? View.VISIBLE : View.GONE);
        TextView btn = (TextView) recallRef;
        if (btn != null) btn.setText(uiOverlay ? "▾" : "≡");
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private static int clampInt(int value, int lo, int hi) {
        return Math.max(lo, Math.min(hi, value));
    }

    /** 读取持久化位置；首次安装仍用右上角默认位，升级后不覆盖用户拖过的位置。 */
    private void applyRecallPosition() {
        View stack = stackRef;
        View btn = recallRef;
        if (stack == null || btn == null || !(btn.getLayoutParams() instanceof FrameLayout.LayoutParams)) return;
        SharedPreferences prefs = getSharedPreferences(PREF_RECALL, MODE_PRIVATE);
        if (!prefs.contains(KEY_RECALL_X_DP) || !prefs.contains(KEY_RECALL_Y_DP)) return;
        FrameLayout.LayoutParams lp = (FrameLayout.LayoutParams) btn.getLayoutParams();
        int maxX = Math.max(0, stack.getWidth() - btn.getWidth());
        int maxY = Math.max(0, stack.getHeight() - btn.getHeight());
        float density = getResources().getDisplayMetrics().density;
        int x = Math.round(prefs.getFloat(KEY_RECALL_X_DP, 0f) * density);
        int y = Math.round(prefs.getFloat(KEY_RECALL_Y_DP, 0f) * density);
        lp.gravity = Gravity.TOP | Gravity.START;
        lp.leftMargin = clampInt(x, 0, maxX);
        lp.topMargin = clampInt(y, 0, maxY);
        lp.rightMargin = 0;
        btn.setLayoutParams(lp);
    }

    /** 拖动开始前把 Gravity.END 的右边距换算成绝对左边距，后续统一按 TOP|START 定位。 */
    private void ensureRecallAbsolute(FrameLayout.LayoutParams lp, View stack, View btn) {
        if ((lp.gravity & Gravity.END) != Gravity.END) return;
        int maxX = Math.max(0, stack.getWidth() - btn.getWidth());
        int left = stack.getWidth() - btn.getWidth() - lp.rightMargin;
        lp.gravity = Gravity.TOP | Gravity.START;
        lp.leftMargin = clampInt(left, 0, maxX);
        lp.rightMargin = 0;
        btn.setLayoutParams(lp);
    }

    /** 轻点仍切换 UI；按住移动超过阈值则拖动按钮，松手保存位置。 */
    private boolean onRecallTouch(View v, MotionEvent event) {
        if (stackRef == null || !(v.getLayoutParams() instanceof FrameLayout.LayoutParams)) return false;
        FrameLayout.LayoutParams lp = (FrameLayout.LayoutParams) v.getLayoutParams();
        switch (event.getActionMasked()) {
            case MotionEvent.ACTION_DOWN:
                ensureRecallAbsolute(lp, stackRef, v);
                recallDownX = event.getRawX();
                recallDownY = event.getRawY();
                recallStartLeft = lp.leftMargin;
                recallStartTop = lp.topMargin;
                recallDragging = false;
                v.setPressed(true);
                return true;
            case MotionEvent.ACTION_MOVE: {
                float dx = event.getRawX() - recallDownX;
                float dy = event.getRawY() - recallDownY;
                if (!recallDragging && Math.abs(dx) + Math.abs(dy) > dp(5)) recallDragging = true;
                if (recallDragging) {
                    int maxX = Math.max(0, stackRef.getWidth() - v.getWidth());
                    int maxY = Math.max(0, stackRef.getHeight() - v.getHeight());
                    lp.leftMargin = clampInt(Math.round(recallStartLeft + dx), 0, maxX);
                    lp.topMargin = clampInt(Math.round(recallStartTop + dy), 0, maxY);
                    v.setLayoutParams(lp);
                }
                return true;
            }
            case MotionEvent.ACTION_UP:
                v.setPressed(false);
                if (recallDragging) {
                    float density = getResources().getDisplayMetrics().density;
                    getSharedPreferences(PREF_RECALL, MODE_PRIVATE).edit()
                        .putFloat(KEY_RECALL_X_DP, lp.leftMargin / density)
                        .putFloat(KEY_RECALL_Y_DP, lp.topMargin / density)
                        .apply();
                } else {
                    toggleUiOverlay();
                }
                recallDragging = false;
                return true;
            case MotionEvent.ACTION_CANCEL:
                v.setPressed(false);
                recallDragging = false;
                return true;
            default:
                return false;
        }
    }

    /** 由 BrowserController.showContentViews 回调：起始页 false / 网页 true。 */
    void setContentMode(boolean webVisible) {
        runOnUiThread(() -> {
            if (trustedUiRef == null || contentRef == null) return;
            uiOverlay = false;
            TextView btn = (TextView) recallRef;
            if (btn != null) btn.setText("≡");
            if (webVisible) {
                // 网页全屏：内容铺满、前端 UI 收起、显示唤回按钮。
                contentRef.setVisibility(View.VISIBLE);
                trustedUiRef.setVisibility(View.GONE);
                if (recallRef != null) {
                    recallRef.setVisibility(View.VISIBLE);
                    applyRecallPosition();
                }
            } else {
                // 起始页：前端 UI 铺满、内容隐藏、隐藏唤回按钮。
                contentRef.setVisibility(View.GONE);
                trustedUiRef.setVisibility(View.VISIBLE);
                if (recallRef != null) recallRef.setVisibility(View.GONE);
            }
        });
    }

    /** 从 decorView 系统窗口 insets 读取状态栏高度，兼容 API 20+。 */
    private int statusBarHeight() {
        try {
            android.graphics.Rect rect = new android.graphics.Rect();
            getWindow().getDecorView().getWindowVisibleDisplayFrame(rect);
            if (rect.top > 0) return rect.top;
        } catch (Throwable ignored) { }
        int id = getResources().getIdentifier("status_bar_height", "dimen", "android");
        if (id > 0) {
            try { return getResources().getDimensionPixelSize(id); } catch (Throwable ignored) { }
        }
        return 0;
    }

    private void applyInsets(View spacer) {
        try {
            WindowInsets insets = getWindow().getDecorView().getRootWindowInsets();
            if (insets == null) return;
            int top = insets.getSystemWindowInsetTop();
            if (top <= 0) return;
            ViewGroup.LayoutParams lp = spacer.getLayoutParams();
            if (lp != null && lp.height != top) {
                lp.height = top;
                spacer.setLayoutParams(lp);
            }
        } catch (Throwable ignored) { }
    }

    @Override
    public void onDestroy() {
        if (browserController != null) browserController.destroy();
        super.onDestroy();
    }
}
