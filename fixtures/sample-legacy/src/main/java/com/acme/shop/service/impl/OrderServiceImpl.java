package com.acme.shop.service.impl;

import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Map;

import javax.annotation.Resource;

import org.springframework.stereotype.Service;

import com.acme.shop.dao.OrderDAO;
import com.acme.shop.service.OrderService;
import com.acme.shop.vo.OrderItemVO;
import com.acme.shop.vo.OrderVO;

@Service("orderService")
public class OrderServiceImpl implements OrderService {

    @Resource(name = "orderDAO")
    private OrderDAO orderDAO;

    public List getOrderList(Map paramMap) {
        Map param = new HashMap(paramMap);
        if (param.get("pageNo") == null || "".equals(param.get("pageNo"))) {
            param.put("pageNo", "1");
        }
        // 정렬 컬럼은 화면에서 그대로 넘어온다 (${sortColumn} 주의)
        return orderDAO.selectOrderList(param);
    }

    public OrderVO getOrderDetail(String orderNo) {
        OrderVO vo = orderDAO.selectOrderDetail(orderNo);
        if (vo != null) {
            vo.setItems(orderDAO.selectOrderItems(orderNo));
        }
        return vo;
    }

    public void saveOrder(OrderVO orderVO) {
        orderDAO.insertOrder(orderVO);
        List items = orderVO.getItems();
        if (items != null) {
            int seq = 1;
            for (Iterator it = items.iterator(); it.hasNext();) {
                OrderItemVO item = (OrderItemVO) it.next();
                item.setOrderNo(orderVO.getOrderNo());
                item.setItemSeq(seq++);
                orderDAO.insertOrderItem(item);
            }
        }
        orderDAO.mergeOrderSummary(orderVO);
    }

    public Map settleMonthly(Map param) {
        orderDAO.callSettleProc(param);
        Map result = new HashMap();
        result.put("resultCode", param.get("outResultCode"));
        return result;
    }
}
