package com.acme.shop.dao;

import java.util.List;
import java.util.Map;

/** namespace 일치 Mapper 인터페이스 패턴 */
public interface ProductMapper {

    List selectProductList(Map param);

    List selectCategoryTree(Map param);

    int updateStockSync(Map param);

    int deleteProduct(String productId);
}
