package example.standard.product;

import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;
import example.standard.common.ApiResponse;

@RestController
public class ProductController {
    private final ProductService productService;

    public ProductController(ProductService productService) {
        this.productService = productService;
    }

    @GetMapping("/api/products")
    public ResponseEntity<ApiResponse<String>> list() {
        return ResponseEntity.ok(ApiResponse.ok(productService.name()));
    }
}
