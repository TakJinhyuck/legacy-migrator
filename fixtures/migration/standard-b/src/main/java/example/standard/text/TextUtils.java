package example.standard.text;

public final class TextUtils {
    private TextUtils() {}
    public static boolean isBlank(String s) {
        return s == null || s.isBlank();
    }
}
