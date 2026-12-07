package com.acme.shop.dao;

import java.util.List;
import java.util.Map;

import org.mybatis.spring.SqlSessionTemplate;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Repository;

import com.acme.shop.vo.OrderItemVO;
import com.acme.shop.vo.OrderVO;

/** sqlSession 문자열 호출 패턴 ("namespace.id") */
@Repository("orderDAO")
public class OrderDAO {

    @Autowired
    private SqlSessionTemplate sqlSession;

    public List selectOrderList(Map param) {
        return sqlSession.selectList("order.selectOrderList", param);
    }

    public OrderVO selectOrderDetail(String orderNo) {
        return (OrderVO) sqlSession.selectOne("order.selectOrderDetail", orderNo);
    }

    public List selectOrderItems(String orderNo) {
        return sqlSession.selectList("order.selectOrderItems", orderNo);
    }

    public int insertOrder(OrderVO vo) {
        return sqlSession.insert("order.insertOrder", vo);
    }

    public int insertOrderItem(OrderItemVO item) {
        return sqlSession.insert("order.insertOrderItem", item);
    }

    public int mergeOrderSummary(OrderVO vo) {
        return sqlSession.update("order.mergeOrderSummary", vo);
    }

    public void callSettleProc(Map param) {
        sqlSession.selectOne("order.callSettleProc", param);
    }
}
