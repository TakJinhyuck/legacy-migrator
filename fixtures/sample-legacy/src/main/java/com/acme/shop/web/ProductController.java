package com.acme.shop.web;

import java.util.HashMap;
import java.util.List;
import java.util.Map;

import javax.servlet.http.HttpServletRequest;

import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Controller;
import org.springframework.ui.ModelMap;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestMethod;

import com.acme.shop.service.ProductService;

@Controller
public class ProductController {

    @Autowired
    private ProductService productService;

    @RequestMapping("/product/list.do")
    public String productList(HttpServletRequest request, ModelMap model) {
        Map param = new HashMap();
        param.put("keyword", request.getParameter("keyword"));
        param.put("categoryId", request.getParameter("categoryId"));
        param.put("minPrice", request.getParameter("minPrice"));
        param.put("maxPrice", request.getParameter("maxPrice"));
        param.put("useYn", "Y");
        model.addAttribute("list", productService.getProductList(param));
        return "product/list";
    }

    @RequestMapping(value = "/product/categoryTree.do", method = RequestMethod.GET)
    public String categoryTree(HttpServletRequest request, ModelMap model) {
        Map param = new HashMap();
        param.put("rootId", request.getParameter("rootId"));
        List tree = productService.getCategoryTree(param);
        model.addAttribute("tree", tree);
        return "product/tree";
    }

    @RequestMapping(value = "/product/syncStock.do", method = RequestMethod.POST)
    public String syncStock(HttpServletRequest request, ModelMap model) {
        Map param = new HashMap();
        param.put("productIds", request.getParameterValues("productId"));
        int cnt = productService.syncStock(param);
        model.addAttribute("updated", Integer.valueOf(cnt));
        return "product/sync";
    }

    @RequestMapping(value = "/product/delete.do", method = RequestMethod.POST)
    public String deleteProduct(HttpServletRequest request) {
        productService.deleteProduct(request.getParameter("productId"));
        return "redirect:/product/list.do";
    }
}
