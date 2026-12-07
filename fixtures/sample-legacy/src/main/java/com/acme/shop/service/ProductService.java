package com.acme.shop.service;

import java.util.List;
import java.util.Map;

public interface ProductService {

    List getProductList(Map param);

    List getCategoryTree(Map param);

    int syncStock(Map param);

    void deleteProduct(String productId);
}
