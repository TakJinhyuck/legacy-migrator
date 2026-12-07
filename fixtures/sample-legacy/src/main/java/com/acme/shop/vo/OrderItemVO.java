package com.acme.shop.vo;

public class OrderItemVO {

    private String orderNo;
    private int itemSeq;
    private String productId;
    private int qty;
    private String discountYn;

    public String getOrderNo() { return orderNo; }
    public void setOrderNo(String orderNo) { this.orderNo = orderNo; }
    public int getItemSeq() { return itemSeq; }
    public void setItemSeq(int itemSeq) { this.itemSeq = itemSeq; }
    public String getProductId() { return productId; }
    public void setProductId(String productId) { this.productId = productId; }
    public int getQty() { return qty; }
    public void setQty(int qty) { this.qty = qty; }
    public String getDiscountYn() { return discountYn; }
    public void setDiscountYn(String discountYn) { this.discountYn = discountYn; }
}
