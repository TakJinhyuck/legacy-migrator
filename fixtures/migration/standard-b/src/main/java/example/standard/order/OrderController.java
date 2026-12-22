package example.standard.order;

import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;
import example.standard.common.CommonResponse;

@RestController
public class OrderController {
    @GetMapping("/api/orders")
    public CommonResponse<String> list() {
        return CommonResponse.ok("order");
    }
}
