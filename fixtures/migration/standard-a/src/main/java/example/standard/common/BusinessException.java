package example.standard.common;

public class BusinessException extends RuntimeException {
    public BusinessException(String code) { super(code); }
}
