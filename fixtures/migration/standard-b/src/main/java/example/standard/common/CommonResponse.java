package example.standard.common;

public record CommonResponse<T>(String code, T data) {
    public static <T> CommonResponse<T> ok(T data) { return new CommonResponse<>("OK", data); }
}
