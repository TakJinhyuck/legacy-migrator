package example.standard.file;

import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
public class FileController {
    @GetMapping("/api/files/download")
    public ResponseEntity<byte[]> download() {
        return ResponseEntity.ok(new byte[0]);
    }
}
