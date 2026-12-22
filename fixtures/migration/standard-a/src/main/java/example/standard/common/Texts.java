package example.standard.common;

public final class Texts {
    private Texts() {}
    public static boolean isBlank(String s) {
        return s == null || s.trim().isEmpty();
    }
}
