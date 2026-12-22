package example.standard.common;

public class ApiResponse<T> {
    private final String code;
    private final T data;
    private ApiResponse(String code, T data) { this.code = code; this.data = data; }
    public static <T> ApiResponse<T> ok(T data) { return new ApiResponse<T>("OK", data); }
    public String getCode() { return code; }
    public T getData() { return data; }
}
