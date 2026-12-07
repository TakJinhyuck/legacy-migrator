package com.acme.shop.service.impl;

import java.util.List;
import java.util.Map;

import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;

import com.acme.shop.dao.ProductMapper;
import com.acme.shop.service.ProductService;

@Service
public class ProductServiceImpl implements ProductService {

    @Autowired
    private ProductMapper productMapper;

    public List getProductList(Map param) {
        return productMapper.selectProductList(param);
    }

    public List getCategoryTree(Map param) {
        if (param.get("rootId") == null) {
            param.put("rootId", "ROOT");
        }
        return productMapper.selectCategoryTree(param);
    }

    public int syncStock(Map param) {
        return productMapper.updateStockSync(param);
    }

    public void deleteProduct(String productId) {
        productMapper.deleteProduct(productId);
    }
}
