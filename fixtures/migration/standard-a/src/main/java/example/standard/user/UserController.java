package example.standard.user;

import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;
import example.standard.common.ApiResponse;

@RestController
public class UserController {
    private final UserService userService;

    public UserController(UserService userService) {
        this.userService = userService;
    }

    @GetMapping("/api/users")
    public ResponseEntity<ApiResponse<String>> list() {
        return ResponseEntity.ok(ApiResponse.ok(userService.name()));
    }
}
